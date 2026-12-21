import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ChildHandle, SpawnResult } from '@ferretry/kernel/contract';
import type { SshAgentPolicy } from '../../../contract/ssh-agents.ts';
import { type FolderClaims, sshAgentsFor } from '../../../daemon/lib/ssh-agents/api.ts';
import { generateEd25519 } from '../../../daemon/lib/ssh-agents/openssh.ts';
import { bareNames, tmpRunFolder } from '../../support/run-folder.ts';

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

/** A spawn whose agents record the SIGTERMs they get, by the socket they were started for. */
function recording() {
  const killed: string[] = [];
  const empty = () => new ReadableStream<Uint8Array>({ start: c => c.close() });
  const tools = {
    run: async (_program: string, args: readonly string[]): Promise<SpawnResult> => ({
      exitCode: args[0] === '-l' ? 1 : 0,
      signal: null,
      stdout: '',
      stderr: '',
    }),
    start: (_program: string, args: readonly string[]): ChildHandle => {
      let end: () => void = () => undefined;
      return {
        pid: 1,
        stdout: empty(),
        stderr: empty(),
        write: () => undefined,
        kill: signal => {
          killed.push(`${args.at(-1) ?? ''}:${signal ?? 'SIGTERM'}`);
          end();
        },
        exited: new Promise<number | null>(resolve => {
          end = () => resolve(0);
        }),
        pipes: [],
        closePipes: () => undefined,
      };
    },
  };
  return { tools, killed };
}

describe('the loan of the supervisor (SshAgentsPort), built for one borrower', () => {
  const claims = (): FolderClaims => new Map();

  test('a supervisor over the borrower’s folder writes the borrower’s pinned known_hosts, not Accounts’', async () => {
    const folder = tmpRunFolder();
    try {
      const supervisor = sshAgentsFor('git-accounts', claims()).supervise({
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

  test('the loan and its supervisor are plain objects of the scoped methods only: no process table, no sweep, no class behind them', () => {
    const folder = tmpRunFolder();
    try {
      const loan = sshAgentsFor('git-accounts', claims());
      expect(Object.keys(loan).sort()).toEqual(['generateKey', 'supervise']);
      const supervisor = loan.supervise({ spawn, clock, log: quiet, folder, programs: bareNames, policy });
      expect(Object.keys(supervisor).sort()).toEqual([
        'knownHostsFile',
        'publicKeyFile',
        'release',
        'socketFor',
        'socketPath',
        'stop',
        'stopAll',
      ]);
      expect(Object.isFrozen(loan) && Object.isFrozen(supervisor)).toBe(true);
      expect(Object.getPrototypeOf(supervisor)).toBe(Object.prototype);
    } finally {
      folder.destroy();
    }
  });

  test('borrower A cannot stop, release or reach borrower B’s agent, even under the very same agent name', async () => {
    const mine = tmpRunFolder();
    const theirs = tmpRunFolder();
    try {
      const shared = claims();
      const a = recording();
      const b = recording();
      const asA = sshAgentsFor('plugin-a', shared).supervise({
        spawn: a.tools,
        clock,
        log: quiet,
        folder: mine,
        programs: bareNames,
        policy,
      });
      const asB = sshAgentsFor('plugin-b', shared).supervise({
        spawn: b.tools,
        clock,
        log: quiet,
        folder: theirs,
        programs: bareNames,
        policy,
      });
      const ID = 'pk-0000000000000077';
      const OTHER = 'pk-0000000000000088';
      for (const id of [ID, OTHER]) {
        expect(await asA.socketFor(id, async () => 'KEY-A')).toBe(`${mine.path}/${id}.sock`);
        expect(await asB.socketFor(id, async () => 'KEY-B')).toBe(`${theirs.path}/${id}.sock`);
      }
      // A stops one of ITS agents and releases another, under names B uses too: B's children are never signalled.
      asA.stop(ID);
      await asA.release(OTHER);
      expect(a.killed.sort()).toEqual([`${mine.path}/${ID}.sock:SIGTERM`, `${mine.path}/${OTHER}.sock:SIGTERM`]);
      expect(b.killed).toEqual([]);
      expect(await asB.socketFor(ID, async () => 'KEY-B')).toBe(`${theirs.path}/${ID}.sock`);
      await asB.stopAll();
      expect(b.killed.sort()).toEqual([`${theirs.path}/${ID}.sock:SIGTERM`, `${theirs.path}/${OTHER}.sock:SIGTERM`]);
    } finally {
      mine.destroy();
      theirs.destroy();
    }
  });

  test('a folder is its first borrower’s: another plugin cannot supervise it, the same plugin can again', () => {
    const folder = tmpRunFolder();
    try {
      const shared = claims();
      const options = { spawn, clock, log: quiet, folder, programs: bareNames, policy };
      sshAgentsFor('plugin-a', shared).supervise(options);
      expect(() => sshAgentsFor('plugin-b', shared).supervise(options)).toThrow('belongs to another plugin');
      expect(() => sshAgentsFor('plugin-a', shared).supervise(options)).not.toThrow();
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
