import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AgentProcessTable, SshAgentPolicy } from '../../../contract/ssh-agents.ts';
import { agentKey } from '../../../daemon/lib/ssh-agents/agent-key.ts';
import { sshAgentsApi } from '../../../daemon/lib/ssh-agents/api.ts';
import { generateEd25519 } from '../../../daemon/lib/ssh-agents/openssh.ts';
import { bareNames, tmpRunFolder } from '../../support/run-folder.ts';

const none: AgentProcessTable = { list: async () => [], read: async () => undefined, terminate: () => false };
const policy: SshAgentPolicy = {
  label: 'borrower',
  knownHosts: () => 'example.test ssh-ed25519 AAAA\n',
  unavailable: () => {
    throw new Error('not used here');
  },
};
const quiet = { warn: () => undefined };
const clock = { after: () => () => undefined, sleep: async () => undefined };
const spawn = {
  run: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }),
  start: () => {
    throw new Error('no agent starts in this test');
  },
};

describe('the loan of the one supervisor (SshAgentsPort)', () => {
  test('a key’s agent name is `pk-` and 16 hex characters, stable per (project, account) pair and different for another', () => {
    const api = sshAgentsApi({ processTable: () => none, uid: 1, self: 2 });
    expect(api.agentKey('p1', 'a1')).toMatch(/^pk-[0-9a-f]{16}$/u);
    expect(api.agentKey('p1', 'a1')).toBe(agentKey('p1', 'a1'));
    expect(api.agentKey('p1', 'a1')).not.toBe(api.agentKey('p2', 'a1'));
    expect(api.agentKey('p1', 'a1')).not.toBe(api.agentKey('p1', 'a2'));
  });

  test('a supervisor over the borrower’s folder writes the borrower’s pinned known_hosts, not Accounts’', async () => {
    const folder = tmpRunFolder();
    try {
      const supervisor = sshAgentsApi({ processTable: () => none, uid: 1, self: 2 }).supervise({
        spawn,
        clock,
        log: quiet,
        folder,
        programs: bareNames,
        policy,
      });
      const file = await supervisor.knownHostsFile();
      expect(file).toBe(`${folder.path}/known_hosts`);
      expect(await Bun.file(file).text()).toBe('example.test ssh-ed25519 AAAA\n');
    } finally {
      folder.destroy();
    }
  });

  test('the boot sweep reads the process table made over the borrower’s spawn, and an own table wins', async () => {
    const folder = tmpRunFolder();
    try {
      const seen: unknown[] = [];
      const made = (table: string): AgentProcessTable => ({
        list: async () => {
          seen.push(table);
          return [];
        },
        read: async () => undefined,
        terminate: () => false,
      });
      const lent = sshAgentsApi({ processTable: given => (given === spawn ? made('host') : none), uid: 1, self: 2 });
      const base = { spawn, clock, log: quiet, folder, programs: bareNames, policy };
      await lent.supervise(base).sweepLeftovers();
      await lent.supervise({ ...base, processes: made('own') }).sweepLeftovers();
      expect(seen).toEqual(['host', 'own']);
    } finally {
      folder.destroy();
    }
  });
});

describe('a fresh ed25519 key', () => {
  const have = spawnSync('which', ['ssh-keygen'], { stdio: 'ignore' }).status === 0;

  test('the public line, the fingerprint and the private text agree', () => {
    const made = generateEd25519('label');
    expect(made.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]+={0,2} label$/u);
    expect(made.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/u);
    expect(made.privateKey.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----\n')).toBe(true);
    expect(generateEd25519('label').publicKey).not.toBe(made.publicKey);
  });

  test.skipIf(!have)('ssh-keygen reads the private half and prints the same public key and fingerprint', () => {
    const made = generateEd25519('label');
    const dir = mkdtempSync(`${tmpdir()}/ga-key-`);
    try {
      writeFileSync(`${dir}/k`, made.privateKey, { mode: 0o600 });
      const pub = spawnSync('ssh-keygen', ['-y', '-f', `${dir}/k`], { encoding: 'utf8' }).stdout.trim();
      expect(pub).toBe(made.publicKey);
      const print = spawnSync('ssh-keygen', ['-l', '-f', `${dir}/k`], { encoding: 'utf8' }).stdout;
      expect(print).toContain(made.fingerprint);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
