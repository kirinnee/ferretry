/**
 * The round runner's host adapters over the kernel's REAL spawn (E10, R1 blocker 4): the code that runs text a ferret wrote into
 * a spec is exercised with real processes, not a fake `SpawnPort`: the own-group kill at the timeout (a grandchild goes with
 * its parent), the sealed environment (only the sealed names, never a secret the daemon holds) and `git rev-parse` in a real
 * repository. The decisions the runner makes on these answers are the unit tier's; this file proves the answers are real.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootHandle } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import { commandsAdapter, gitAdapter, type HostDeps } from '../../daemon/lib/rounds/adapters.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const PATH = process.env.PATH ?? '/usr/bin:/bin';
/** The nine names a sealed child may inherit (`SpawnOptions.sealed`). */
const SEALED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM'];
/** What a POSIX shell adds to its own environment. */
const BY_THE_SHELL = ['PWD', 'OLDPWD', 'SHLVL', '_'];

function fixture() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'fy-rounds-')));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  // The daemon holds a secret in its own environment; a sealed child must never see it.
  const daemonEnv = { PATH, HOME: folder, FY_ROUND_TEST_SECRET: 'hunter2' };
  const sealedBase = { PATH, HOME: folder };
  const root = {
    resolve: (name: string) => (name.includes('..') ? err('outside') : ok(name === '' ? folder : join(folder, name))),
  } as unknown as RootHandle;
  const host: HostDeps = {
    spawn: bunSpawn(daemonEnv, () => undefined, {}, sealedBase),
    clock: systemClock(),
    work: () => root,
    placement: () => ({ place: async (_ferret: string, argv: readonly string[]) => ok(argv) }) as never,
  };
  return { folder, host, commands: commandsAdapter(host), git: gitAdapter(host) };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('a checkpoint command on the real kernel spawn', () => {
  test('a command that finishes answers its exit code and the tail of what it wrote', async () => {
    const { commands, folder } = fixture();
    const done = await commands.run({
      lead: 'fy-lead',
      folder,
      command: 'echo built; echo oops >&2; exit 3',
      timeoutMs: 30_000,
    });
    expect(done.exitCode).toBe(3);
    expect(done.timedOut).toBe(false);
    expect(done.tail).toContain('built');
    expect(done.tail).toContain('oops');
  });

  test('`sh -c sleep 60` is killed at the timeout', async () => {
    const { commands, folder } = fixture();
    const result = await commands.run({ lead: 'fy-lead', folder, command: 'sleep 60', timeoutMs: 300 });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
  });

  test('a grandchild the command started is gone with it: the whole process group is killed', async () => {
    const { commands, folder } = fixture();
    // `sleep 60 &` is the command's own child; the shell waits for it, so only a group kill can end both.
    const result = await commands.run({
      lead: 'fy-lead',
      folder,
      command: 'sleep 60 & echo $! > grandchild.pid; wait',
      timeoutMs: 500,
    });
    expect(result.timedOut).toBe(true);
    const pid = Number(readFileSync(join(folder, 'grandchild.pid'), 'utf8').trim());
    expect(Number.isInteger(pid)).toBe(true);
    // The kill is delivered by the kernel; give the process table a moment to reap it.
    for (let attempt = 0; attempt < 100 && alive(pid); attempt += 1) await Bun.sleep(50);
    expect(alive(pid)).toBe(false);
  });

  test('a grandchild that holds the pipes open past the command does not hang the check', async () => {
    const { commands, folder } = fixture();
    const result = await commands.run({
      lead: 'fy-lead',
      folder,
      command: 'sleep 60 & echo $! > held.pid; echo started',
      timeoutMs: 30_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.tail).toContain('started');
    const pid = Number(readFileSync(join(folder, 'held.pid'), 'utf8').trim());
    for (let attempt = 0; attempt < 100 && alive(pid); attempt += 1) await Bun.sleep(50);
    expect(alive(pid)).toBe(false);
  });

  test('`env` shows only the sealed names, and nothing the daemon holds', async () => {
    const { commands, folder } = fixture();
    const result = await commands.run({ lead: 'fy-lead', folder, command: 'env', timeoutMs: 30_000 });
    expect(result.exitCode).toBe(0);
    const names = result.tail.split('\n').map(line => line.split('=')[0] as string);
    expect(names).toContain('PATH');
    expect(names.filter(name => !SEALED.includes(name) && !BY_THE_SHELL.includes(name))).toEqual([]);
    expect(result.tail).not.toContain('hunter2');
    expect(result.tail).not.toContain('FY_ROUND_TEST_SECRET');
  });

  test('a command runs in the folder it was given, and a folder outside the lead’s own is refused', async () => {
    const { commands, folder } = fixture();
    writeFileSync(join(folder, 'here.txt'), 'x');
    const here = await commands.run({ lead: 'fy-lead', folder, command: 'ls', timeoutMs: 30_000 });
    expect(here.tail).toContain('here.txt');
    const outside = await commands.run({ lead: 'fy-lead', folder: '/', command: 'ls', timeoutMs: 30_000 });
    expect(outside.exitCode).toBeNull();
    expect(outside.tail).toContain('outside');
  });
});

describe('reading the head in a real repository', () => {
  const run = (cwd: string, ...args: string[]): string => {
    const answer = Bun.spawnSync(['git', ...args], {
      cwd,
      env: {
        PATH,
        HOME: cwd,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'fy',
        GIT_AUTHOR_EMAIL: 'fy@example.invalid',
        GIT_COMMITTER_NAME: 'fy',
        GIT_COMMITTER_EMAIL: 'fy@example.invalid',
      },
    });
    if (answer.exitCode !== 0) throw new Error(new TextDecoder().decode(answer.stderr));
    return new TextDecoder().decode(answer.stdout).trim();
  };

  test('`git rev-parse` answers the commit the folder is on, and follows a new commit', async () => {
    const { folder, git } = fixture();
    run(folder, 'init', '-q', '-b', 'main');
    writeFileSync(join(folder, 'a.txt'), 'a');
    run(folder, 'add', 'a.txt');
    run(folder, 'commit', '-q', '-m', 'one');
    const first = run(folder, 'rev-parse', 'HEAD');
    expect(await git.head('fy-lead', folder)).toEqual(ok(first));
    writeFileSync(join(folder, 'b.txt'), 'b');
    run(folder, 'add', 'b.txt');
    run(folder, 'commit', '-q', '-m', 'two');
    const second = run(folder, 'rev-parse', 'HEAD');
    expect(second).not.toBe(first);
    expect(await git.head('fy-lead', folder)).toEqual(ok(second));
  });

  test('a folder that is not a repository, and one the lead does not hold, are answers, never a guess', async () => {
    const { folder, git } = fixture();
    const notARepository = await git.head('fy-lead', folder);
    expect(notARepository.ok).toBe(false);
    const outside = await git.head('fy-lead', '/');
    expect(outside.ok).toBe(false);
  });
});
