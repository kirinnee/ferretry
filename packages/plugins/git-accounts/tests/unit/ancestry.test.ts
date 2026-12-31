import { describe, expect, test } from 'bun:test';
import { pushOverwrites } from '../../daemon/adapters/ancestry.ts';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const GIT = async () => ({ program: '/usr/bin/git', path: '/usr/bin' }) as never;

const made = (exitCode: number | 'throws', folder: string | null = '/work') => {
  const calls: string[][] = [];
  const spawn = {
    run: async (_program: string, args: readonly string[]) => {
      calls.push([...args]);
      if (exitCode === 'throws') throw new Error('no git');
      return { exitCode, stdout: '', stderr: '' };
    },
  };
  return { calls, overwrites: pushOverwrites(spawn as never, GIT, async () => folder ?? undefined) };
};

describe('a push overwrites when the old commit is no ancestor of the new one, and when that is not known', () => {
  test('contained is no overwrite; one git read, exactly that form', async () => {
    const { calls, overwrites } = made(0);
    expect(await overwrites({ ferret: 'f', oldSha: OLD, newSha: NEW })).toBe(false);
    expect(calls).toEqual([
      ['-c', 'core.fsmonitor=false', '-C', '/work', 'merge-base', '--is-ancestor', '--end-of-options', OLD, NEW],
    ]);
  });

  test('not an ancestor (1), or a commit the folder does not know (128), or a failed call, is an overwrite', async () => {
    for (const exitCode of [1, 128, 'throws'] as const)
      expect(await made(exitCode).overwrites({ ferret: 'f', oldSha: OLD, newSha: NEW })).toBe(true);
  });

  test('a ferret with no folder, or a word that is no commit, is an overwrite and git is not asked', async () => {
    const none = made(0, null);
    expect(await none.overwrites({ ferret: 'f', oldSha: OLD, newSha: NEW })).toBe(true);
    const odd = made(0);
    expect(await odd.overwrites({ ferret: 'f', oldSha: '--upload-pack=x', newSha: NEW })).toBe(true);
    expect(none.calls.concat(odd.calls)).toEqual([]);
  });

  test('a new branch overwrites nothing and needs no git', async () => {
    const { calls, overwrites } = made(1);
    expect(await overwrites({ ferret: 'f', oldSha: '0'.repeat(40), newSha: NEW })).toBe(false);
    expect(calls).toEqual([]);
  });
});
