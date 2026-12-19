/**
 * `cloneWithProgress` over a REAL `git` on a temp disk: a local bare repository cloned through `file://`, the way an https
 * or ssh address would be, with the child started and its stderr streamed exactly as the kernel's spawn port does it.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KernelPorts, SpawnOptions } from '@ferretry/kernel/contract';
import { cloneWithProgress } from '../../../daemon/adapters/clone-progress.ts';
import type { CloneProgress } from '../../../daemon/features/jobs/progress-parse.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

/** Only `start` is used: the real program, its env the test's own plus what the adapter asked for. */
const spawn = {
  start: (program: string, args: readonly string[], options?: SpawnOptions) => {
    const child = Bun.spawn([program, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, ...(options?.env as Record<string, string> | undefined) },
    });
    return {
      pid: child.pid,
      stdout: child.stdout,
      stderr: child.stderr,
      write: () => undefined,
      kill: () => child.kill(),
      exited: child.exited,
      pipes: [],
      closePipes: () => undefined,
    };
  },
} as unknown as KernelPorts['spawn'];

/** The clock's one timer, never fired here (a clone is not left running 30 minutes by a test). */
const kernel = { spawn, clock: { after: () => () => undefined } } as unknown as Pick<KernelPorts, 'spawn' | 'clock'>;

const git = async (cwd: string, ...args: string[]) => {
  const child = Bun.spawn(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if ((await child.exited) !== 0) throw new Error(`git ${args.join(' ')} failed`);
};

/** A bare repository with `files` commits of a few KB each, so the clone has objects to receive. */
async function remote(files = 20) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-clone-`));
  parents.push(parent);
  const work = join(parent, 'work');
  await git(parent, 'init', '-q', work);
  for (let n = 0; n < files; n++) {
    await Bun.write(join(work, `f${n}.txt`), `${n}\n`.repeat(2000));
    await git(work, 'add', '.');
    await git(work, 'commit', '-q', '-m', `c${n}`);
  }
  const bare = join(parent, 'remote.git');
  await git(parent, 'clone', '-q', '--bare', work, bare);
  return { parent, url: `file://${bare}` };
}

describe('cloning through git’s own progress', () => {
  test('clones, and reports phases in git’s order with only numbers git printed', async () => {
    const { parent, url } = await remote();
    const heard: CloneProgress[] = [];
    const dest = join(parent, 'dest');

    await cloneWithProgress(kernel, url, dest, progress => {
      if ('message' in progress && progress.message !== undefined) heard.push(progress as CloneProgress);
    });

    expect((await stat(join(dest, '.git'))).isDirectory()).toBe(true);
    expect(heard.length).toBeGreaterThan(0);
    const order = ['connecting', 'receiving', 'resolving', 'checkout'];
    const phases = heard.map(item => order.indexOf(item.phase));
    expect(phases).toEqual([...phases].sort((a, b) => a - b));
    expect(heard.some(item => item.phase === 'receiving')).toBe(true);
    for (const item of heard) if (item.percent !== undefined) expect(item.percent).toBeGreaterThanOrEqual(0);
    expect(Math.max(...heard.filter(item => item.phase === 'receiving').map(item => item.percent ?? 0))).toBe(100);
  });
  test('a repository that is not there fails with git’s sentence, and nothing is left at the destination', async () => {
    const { parent } = await remote(1);
    const dest = join(parent, 'dest');
    const failure = await cloneWithProgress(kernel, `file://${join(parent, 'missing.git')}`, dest).catch(
      error => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toMatch(/^fatal: /u);
    expect((failure as Error).message).not.toContain(parent);
    await expect(stat(dest)).rejects.toThrow();
  });
  test('an address with a token in it never comes back in the failure sentence', async () => {
    const { parent } = await remote(1);
    const address = `file://me:ghp_SECRETTOKEN@${join(parent, 'missing.git')}`;
    const failure = await cloneWithProgress(kernel, address, join(parent, 'dest')).catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain('SECRETTOKEN');
  });
  test('a git that cannot start is a plain sentence, not a crash', async () => {
    const broken = {
      spawn: {
        start: () => {
          throw new Error('spawn denied');
        },
      },
      clock: { after: () => () => undefined },
    } as unknown as Pick<KernelPorts, 'spawn' | 'clock'>;
    await expect(cloneWithProgress(broken, 'https://github.com/o/r.git', '/nowhere')).rejects.toThrow(
      'git could not be started',
    );
  });
});
