import { describe, expect, test } from 'bun:test';
import { seenOfBranch } from '../../daemon/features/ferret/seen.ts';

const pull = (number: number, headRef: string, state = 'open') => ({
  url: `https://github.com/octo/demo/pull/${number}`,
  headRef,
  state,
  ci: 'passing',
  draft: false,
});
const read = seenOfBranch({
  projects: {
    list: async () => [{ id: 'p1', name: 'demo', path: '/work/demo', repos: [] }] as never,
    ownershipOfFolder: async () => ({ project: undefined, commonDirectory: undefined }) as never,
  },
  watched: async () =>
    ({
      projects: [
        { project: 'p0', repos: [{ checkedAt: 'x', pulls: [pull(1, 'feat/a')] }] },
        {
          project: 'p1',
          repos: [{ checkedAt: 'now', pulls: [pull(2, 'feat/a'), pull(3, 'feat/b'), pull(4, 'feat/a', 'merged')] }],
        },
      ],
    }) as never,
});

describe('the pull requests the watch holds for a branch', () => {
  test('are the open ones of that branch in the project of the folder', async () => {
    expect(await read('/work/demo/src', 'feat/a')).toEqual([
      { url: 'https://github.com/octo/demo/pull/2', ci: 'passing', draft: false, seenAt: 'now' },
    ]);
  });

  test('are none for a branch nobody watches and for a folder of no project', async () => {
    expect(await read('/work/demo', 'feat/none')).toEqual([]);
    expect(await read('/elsewhere', 'feat/a')).toEqual([]);
  });
});
