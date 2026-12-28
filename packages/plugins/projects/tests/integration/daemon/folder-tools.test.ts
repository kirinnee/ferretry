import { describe, expect, test } from 'bun:test';
import { HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, SpawnResult } from '@ferretry/kernel/contract';
import { kernelDirenvPresent, kernelLinkedWorktree } from '../../../daemon/adapters/folder-tools.ts';

type Call = { program: string; args: readonly string[]; env?: unknown };

/** The kernel's spawn port, answering what Git is scripted to say; `'throw'` is a host without Git. */
function git(answer: Partial<SpawnResult> | 'throw') {
  const calls: Call[] = [];
  const spawn = {
    run: async (program: string, args: readonly string[], options?: { env?: unknown }) => {
      calls.push({ program, args, env: options?.env });
      if (answer === 'throw') throw new Error('Executable not found in $PATH');
      return { exitCode: 0, signal: null, stdout: '', stderr: '', ...answer } as SpawnResult;
    },
  } as unknown as Pick<KernelPorts, 'spawn'>['spawn'];
  return { linked: kernelLinkedWorktree({ spawn }), calls };
}

describe('kernelLinkedWorktree', () => {
  test('a folder whose own git directory is not the common one is a linked worktree', async () => {
    const { linked, calls } = git({ stdout: '/work/lantern/.git/worktrees/wt\n/work/lantern/.git\n' });
    expect(await linked('/work/lantern-wt')).toBe(true);
    // Hardened like every Git child run in a folder somebody else chose, and asked once with the two directories.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.program).toBe('git');
    expect(calls[0]?.args).toEqual([
      ...HARDENED_GIT_ARGUMENTS,
      '-C',
      '/work/lantern-wt',
      'rev-parse',
      '--path-format=absolute',
      '--git-dir',
      '--git-common-dir',
    ]);
    expect(calls[0]?.env).toBeDefined();
  });

  test('a repository, or a folder inside one, has the same directory twice: no worktree', async () => {
    expect(await git({ stdout: '/work/lantern/.git\n/work/lantern/.git\n' }).linked('/work/lantern/src')).toBe(false);
  });

  test('an answer that is no pair of absolute paths is no worktree', async () => {
    expect(await git({ stdout: '.git\n.git\n' }).linked('/work/lantern')).toBe(false);
    expect(await git({ stdout: '/work/lantern/.git\n' }).linked('/work/lantern')).toBe(false);
    expect(await git({ stdout: '' }).linked('/work/lantern')).toBe(false);
  });

  test('a folder Git refuses, and a host without Git, are no worktree', async () => {
    expect(await git({ exitCode: 128 }).linked('/work/plain')).toBe(false);
    expect(await git('throw').linked('/work/plain')).toBe(false);
  });
});

describe('kernelDirenvPresent', () => {
  const paths = (which: () => Promise<string | undefined>) =>
    ({ paths: { which } }) as unknown as Pick<KernelPorts, 'paths'>;

  test('direnv is there when the daemon’s own search path finds it, asked every time', async () => {
    let found: string | undefined = '/usr/bin/direnv';
    const present = kernelDirenvPresent(paths(async () => found));
    expect(await present()).toBe(true);
    found = undefined;
    expect(await present()).toBe(false);
  });

  test('a search that fails is no direnv', async () => {
    const present = kernelDirenvPresent(
      paths(async () => {
        throw new Error('no search');
      }),
    );
    expect(await present()).toBe(false);
  });
});
