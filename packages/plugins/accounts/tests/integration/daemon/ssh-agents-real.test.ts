// The SSH-agent cases that need the REAL programs: the supervisor over the real kernel spawn with a real ssh-agent, and
// the real ssh-keygen reading a key back. Each is skipped where its tool is not installed. Everything the fakes can prove
// stays in tests/unit/ssh-agents (agents.test.ts, api.test.ts): a unit test starts no process.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ChildHandle, Clock, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';
import { bunSpawn } from '@ferretry/kernel/host';
import { AgentSupervisor } from '../../../daemon/lib/ssh-agents/agents.ts';
import { generateEd25519 } from '../../../daemon/lib/ssh-agents/openssh.ts';
import { bareNames, tmpRunFolder } from '../../support/run-folder.ts';

const ID = 'pk-0000000000000077';
const HAVE_TOOLS = ['ssh-agent', 'ssh-add', 'ssh-keygen'].every(tool => Bun.which(tool) !== null);

const folder = tmpRunFolder();
afterAll(() => folder.destroy());

type Tools = Pick<SpawnPort, 'run' | 'start'>;
type Timers = Pick<Clock, 'sleep' | 'after'>;

const realClock: Timers = {
  after: (delay, fn) => {
    const timer = setTimeout(fn, delay);
    return () => clearTimeout(timer);
  },
  sleep: delay => new Promise(resolve => setTimeout(resolve, delay)),
};

const quiet = { warn: () => undefined };

describe.skipIf(!HAVE_TOOLS)('the real kernel spawn with a real ssh-agent (skipped without the tools)', () => {
  const realSpawn = () => {
    const spawn = bunSpawn({ PATH: process.env.PATH ?? '' }, () => undefined, {}, { PATH: process.env.PATH ?? '' });
    const started: ChildHandle[] = [];
    const tools: Tools = {
      run: (program, args, options?: SpawnOptions) => spawn.run(program, args, options),
      start: (program, args, options) => {
        const child = spawn.start(program, args, options);
        started.push(child);
        return child;
      },
    };
    return { tools, started };
  };
  // A throwaway key made here, never one of anybody's.
  const keyText = async (): Promise<string> => {
    const dir = mkdtempSync(`${tmpdir()}/b3k-`);
    try {
      spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'b3-test', '-f', `${dir}/id`]);
      return await Bun.file(`${dir}/id`).text();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test('an agent starts every time through the kernel spawn: its output is read, so it never dies of SIGPIPE', async () => {
    const privateKey = await keyText();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { tools, started } = realSpawn();
      const supervisor = new AgentSupervisor(tools, folder, realClock, quiet, bareNames);
      try {
        const socket = await supervisor.socketFor(ID, () => Promise.resolve(privateKey));
        expect(socket).toBeDefined();
        expect(started).toHaveLength(1);
      } finally {
        await supervisor.stopAll();
      }
    }
  }, 60_000);

  test('an agent killed uncleanly leaves its socket behind and the next start binds the SAME path again', async () => {
    const privateKey = await keyText();
    const { tools, started } = realSpawn();
    const supervisor = new AgentSupervisor(tools, folder, realClock, quiet, bareNames);
    try {
      const first = (await supervisor.socketFor(ID, () => Promise.resolve(privateKey))) as string;
      started[0]?.kill('SIGKILL');
      await started[0]?.exited;
      expect(existsSync(first)).toBe(true);
      const second = (await supervisor.socketFor(ID, () => Promise.resolve(privateKey))) as string;
      // A ferret holding the old `SSH_AUTH_SOCK` still means the right agent.
      expect(second).toBe(first);
      expect(started).toHaveLength(2);
    } finally {
      await supervisor.stopAll();
    }
  }, 30_000);

  test('a daemon restart or update: the new supervisor serves the same socket path, and the old ferret’s ssh-add still works', async () => {
    const privateKey = await keyText();
    const first = realSpawn();
    const one = new AgentSupervisor(first.tools, folder, realClock, quiet, bareNames);
    const socket = (await one.socketFor(ID, () => Promise.resolve(privateKey))) as string;
    const known = await one.knownHostsFile();
    await one.stopAll();
    expect(spawnSync('ssh-add', ['-l'], { env: { PATH: process.env.PATH ?? '', SSH_AUTH_SOCK: socket } }).status).toBe(
      2,
    );
    const second = realSpawn();
    const two = new AgentSupervisor(second.tools, folder, realClock, quiet, bareNames);
    try {
      expect(await two.socketFor(ID, () => Promise.resolve(privateKey))).toBe(socket);
      expect(await two.knownHostsFile()).toBe(known);
      const listed = spawnSync('ssh-add', ['-l'], {
        env: { PATH: process.env.PATH ?? '', SSH_AUTH_SOCK: socket },
        encoding: 'utf8',
      });
      expect(listed.status).toBe(0);
      expect(listed.stdout).toContain('SHA256:');
    } finally {
      await two.stopAll();
    }
  }, 30_000);
});

describe('a fresh ed25519 key', () => {
  test.skipIf(Bun.which('ssh-keygen') === null)(
    'ssh-keygen reads the private half and prints the same public key and fingerprint',
    () => {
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
    },
  );
});
