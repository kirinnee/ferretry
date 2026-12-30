import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { kernelExactCommonDirectory } from '../../../daemon/adapters/folders.ts';

/**
 * The common directory with THREE answers (a repository, truly none, not known) for the question whose wrong answer hands out a
 * project's secrets. A fake git answers by its arguments; every path is made up.
 */
type Done = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };
const NOT_A_REPO: Done = {
  exitCode: 128,
  stdout: '',
  stderr: 'fatal: not a git repository (or any of the parent directories): .git\n',
};

const exact = (answer: (args: readonly string[]) => Done | 'throw') =>
  kernelExactCommonDirectory({
    spawn: {
      run: async (_command: string, args: readonly string[]) => {
        const done = answer(args);
        if (done === 'throw') throw new Error('no git on this host');
        return done;
      },
    },
  } as unknown as Pick<KernelPorts, 'spawn'>);

describe('the exact git common directory', () => {
  test('a repository answers its common directory', async () => {
    const ask = exact(() => ({ exitCode: 0, stdout: '/work/b/.git\n', stderr: '' }));
    expect(await ask('/work/a/b')).toBe('/work/b/.git');
  });

  test('git saying "not a git repository" is TRULY none', async () => {
    expect(await exact(() => NOT_A_REPO)('/work/plain')).toBeUndefined();
  });

  test('the mount-point sentence is also truly none, but a work tree whose repository is GONE is not known', async () => {
    expect(
      await exact(() => ({
        exitCode: 128,
        stdout: '',
        stderr: 'fatal: not a git repository (or any parent up to mount point /work)\n',
      }))('/work/plain'),
    ).toBeUndefined();
    await expect(
      exact(() => ({ exitCode: 128, stdout: '', stderr: 'fatal: not a git repository: (null)\n' }))('/work/b'),
    ).rejects.toThrow();
    await expect(
      exact(() => ({
        exitCode: 128,
        stdout: '',
        stderr: 'fatal: not a git repository: /gone/repo/.git/worktrees/b\n',
      }))('/work/b'),
    ).rejects.toThrow();
  });

  test('with a REAL git: a plain folder is none, a repository its common directory, a work tree whose .git file points nowhere is not known', async () => {
    const run = async (
      _command: string,
      args: readonly string[],
      options?: { readonly env?: Record<string, string> },
    ) => {
      const child = Bun.spawn(['git', ...args], {
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, ...options?.env },
      });
      const [stdout, stderr] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exitCode: await child.exited, stdout, stderr };
    };
    const real = kernelExactCommonDirectory({ spawn: { run } } as unknown as Pick<KernelPorts, 'spawn'>);
    const root = await mkdtemp(join(tmpdir(), 'fy-exact-'));
    try {
      const plain = join(root, 'plain');
      const repo = join(root, 'repo');
      const gone = join(root, 'gone');
      await Promise.all([mkdir(plain), mkdir(repo), mkdir(gone)]);
      await run('git', ['-C', repo, 'init', '-q']);
      await writeFile(join(gone, '.git'), `gitdir: ${join(root, 'moved-away', '.git', 'worktrees', 'gone')}\n`);
      expect(await real(plain)).toBeUndefined();
      expect(await real(repo)).toBe(join(await realpath(repo), '.git'));
      await expect(real(gone)).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('a git that cannot be spawned, ran out of time or failed another way is NOT KNOWN: it throws, never "none"', async () => {
    await expect(exact(() => 'throw')('/work/b')).rejects.toThrow('git could not be asked');
    await expect(exact(() => ({ exitCode: 1, stdout: '', stderr: 'boom' }))('/work/b')).rejects.toThrow();
    // "dubious ownership" is exit 128 too, but it is not the sentence that says there is no repository.
    await expect(
      exact(() => ({
        exitCode: 128,
        stdout: '',
        stderr: "fatal: detected dubious ownership in repository at '/work/b'",
      }))('/work/b'),
    ).rejects.toThrow();
  });

  test('an older git without --path-format answers through the plain form', async () => {
    const ask = exact(args =>
      args.includes('--path-format=absolute')
        ? { exitCode: 129, stdout: '', stderr: 'error: unknown option `path-format=absolute' }
        : { exitCode: 0, stdout: '.git\n', stderr: '' },
    );
    expect(await ask('/work/b')).toBe('/work/b/.git');
  });
});
