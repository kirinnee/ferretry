import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { kernelExactCommonDirectory } from '../../../daemon/adapters/folders.ts';

/** The three answers of the exact common directory against a REAL git (the unit tier may not spawn one). Every path is made up. */
describe('the exact git common directory, with a real git', () => {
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

  test('a program that cannot be started at all is not known (a real spawn failure), never none', async () => {
    const run = async (_command: string, args: readonly string[]) => {
      const child = Bun.spawn(['fy-no-such-program-for-this-row', ...args], { stdout: 'pipe', stderr: 'pipe' });
      return { exitCode: await child.exited, stdout: '', stderr: '' };
    };
    const real = kernelExactCommonDirectory({ spawn: { run } } as unknown as Pick<KernelPorts, 'spawn'>);
    await expect(real(tmpdir())).rejects.toThrow('git could not be asked');
  });
});
