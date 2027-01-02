/**
 * The round runner's host adapters over the kernel's REAL spawn (E10, R1 blocker 4): the code that runs text a ferret wrote into
 * a spec is exercised with real processes, not a fake `SpawnPort`: the own-group kill at the timeout (a grandchild goes with
 * its parent), the sealed environment (only the sealed names, never a secret the daemon holds) and `git rev-parse` in a real
 * repository. The decisions the runner makes on these answers are the unit tier's; this file proves the answers are real.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootHandle } from '@ferretry/kernel/contract';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import { commandsAdapter, gitAdapter, type HostDeps } from '../../daemon/lib/rounds/adapters.ts';
import type { CommandResult, RoundCommands } from '../../daemon/lib/rounds/ports.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const PATH = process.env.PATH ?? '/usr/bin:/bin';
/** The nine names a sealed child may inherit (`SpawnOptions.sealed`). */
const SEALED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM'];
/** What a POSIX shell adds to its own environment. */
const BY_THE_SHELL = ['PWD', 'OLDPWD', 'SHLVL', '_'];

/** One git command in `cwd`, with an identity and no config of the machine's own. */
const git = (cwd: string, ...args: string[]): string => {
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

/** Makes `folder` a repository with one commit holding `files`, and answers that commit. */
const commit = (folder: string, files: Record<string, string> = { 'a.txt': 'a' }): string => {
  git(folder, 'init', '-q', '-b', 'main');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  git(folder, 'add', '.');
  git(folder, 'commit', '-q', '-m', 'one');
  return git(folder, 'rev-parse', 'HEAD');
};

/** One command in a snapshot of `sha` (a detached worktree of the repository): opened, run, closed. */
const exec = async (
  commands: RoundCommands,
  sha: string,
  input: { lead: string; folder: string; command: string; timeoutMs: number },
): Promise<CommandResult> => {
  const snapshot = await commands.open(input.lead, input.folder, sha);
  if (!snapshot.ok) return { exitCode: null, timedOut: false, tail: snapshot.error };
  try {
    return await snapshot.value.run({ command: input.command, timeoutMs: input.timeoutMs });
  } finally {
    await snapshot.value.close();
  }
};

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
    commandName: ferret => `its/${ferret}`,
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
    const sha = commit(folder);
    const done = await exec(commands, sha, {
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
    const sha = commit(folder);
    const result = await exec(commands, sha, { lead: 'fy-lead', folder, command: 'sleep 60', timeoutMs: 300 });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).not.toBe(0);
  });

  test('a grandchild the command started is gone with it: the whole process group is killed', async () => {
    const { commands, folder } = fixture();
    const sha = commit(folder);
    // `sleep 60 &` is the command's own child; the shell waits for it, so only a group kill can end both.
    const result = await exec(commands, sha, {
      lead: 'fy-lead',
      folder,
      command: `sleep 60 & echo $! > ${folder}/grandchild.pid; wait`,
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
    const sha = commit(folder);
    const result = await exec(commands, sha, {
      lead: 'fy-lead',
      folder,
      command: `sleep 60 & echo $! > ${folder}/held.pid; echo started`,
      timeoutMs: 30_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.tail).toContain('started');
    const pid = Number(readFileSync(join(folder, 'held.pid'), 'utf8').trim());
    for (let attempt = 0; attempt < 100 && alive(pid); attempt += 1) await Bun.sleep(50);
    expect(alive(pid)).toBe(false);
  });

  test('`env` shows only the sealed names and whose a start in it is, and nothing the daemon holds', async () => {
    const { commands, folder } = fixture();
    const sha = commit(folder);
    const result = await exec(commands, sha, { lead: 'fy-lead', folder, command: 'env', timeoutMs: 30_000 });
    expect(result.exitCode).toBe(0);
    const names = result.tail.split('\n').map(line => line.split('=')[0] as string);
    expect(names).toContain('PATH');
    expect(names.filter(name => !SEALED.includes(name) && !BY_THE_SHELL.includes(name))).toEqual(['FY_TERMINAL']);
    expect(result.tail).toContain('FY_TERMINAL=its/fy-lead');
    expect(result.tail).not.toContain('hunter2');
    expect(result.tail).not.toContain('FY_ROUND_TEST_SECRET');
  });

  test('a command runs in the folder it was given, and a folder outside the lead’s own is refused', async () => {
    const { commands, folder } = fixture();
    const sha = commit(folder);
    writeFileSync(join(folder, 'here.txt'), 'x');
    git(folder, 'add', '.');
    git(folder, 'commit', '-q', '-m', 'two');
    const second = git(folder, 'rev-parse', 'HEAD');
    expect(second).not.toBe(sha);
    const here = await exec(commands, second, { lead: 'fy-lead', folder, command: 'ls', timeoutMs: 30_000 });
    expect(here.tail).toContain('here.txt');
    const outside = await exec(commands, second, { lead: 'fy-lead', folder: '/', command: 'ls', timeoutMs: 30_000 });
    expect(outside.exitCode).toBeNull();
    expect(outside.tail).toContain('outside');
  });
});

describe('a checkpoint runs on the exact commit, whatever the folder does', () => {
  test('a branch switch and a later commit in the lead’s folder change nothing a command sees, and the checkout is removed', async () => {
    const { commands, folder } = fixture();
    const first = commit(folder, { 'a.txt': 'one' });
    const snapshot = await commands.open('fy-lead', folder, first);
    if (!snapshot.ok) throw new Error(snapshot.error);
    // while the snapshot is open the folder moves on: another commit, and the file in the folder changes
    writeFileSync(join(folder, 'a.txt'), 'two');
    git(folder, 'commit', '-q', '-am', 'two');
    const seen = await snapshot.value.run({ command: 'cat a.txt; echo; git rev-parse HEAD', timeoutMs: 30_000 });
    expect(seen.tail).toBe(`one\n${first}`);
    await snapshot.value.close();
    expect(git(folder, 'worktree', 'list')).not.toContain('fy-round-check');
  });

  test.each(['a hook', 'a watcher'])(
    '%s the repository names does not run when Ferretry makes the checkout',
    async kind => {
      const { commands, folder } = fixture();
      const sha = commit(folder);
      const mark = join(folder, 'ran');
      const program = join(folder, '.git', kind === 'a hook' ? 'hooks/post-checkout' : 'watcher');
      mkdirSync(join(folder, '.git', 'hooks'), { recursive: true });
      writeFileSync(program, `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
      if (kind === 'a watcher') git(folder, 'config', 'core.fsmonitor', program);
      // It is a real one: git runs it for a checkout that is not ours.
      git(folder, 'worktree', 'add', '-q', '--detach', join(folder, 'theirs'), sha);
      expect(existsSync(mark)).toBe(true);
      rmSync(mark);
      const snapshot = await commands.open('fy-lead', folder, sha);
      if (!snapshot.ok) throw new Error(snapshot.error);
      expect(existsSync(mark)).toBe(false);
      await snapshot.value.close();
      // Taking it away is a git of ours too.
      expect(existsSync(mark)).toBe(false);
    },
  );

  test('a commit that is not in the repository is a sentence, never a run on something else', async () => {
    const { commands, folder } = fixture();
    commit(folder);
    const opened = await commands.open('fy-lead', folder, 'f'.repeat(40));
    expect(opened.ok).toBe(false);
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
