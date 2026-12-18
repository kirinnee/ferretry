import { describe, expect, test } from 'bun:test';
import { worktreeInventory } from '../../../daemon/lib/worktree-repair.ts';

const PORCELAIN = [
  'worktree /work/app',
  'HEAD 3c10',
  'branch refs/heads/main',
  '',
  'worktree /work/app-wt1',
  'HEAD 3c10',
  'branch refs/heads/b1',
  '',
  'worktree /work/app-wt3',
  'HEAD 3c10',
  'branch refs/heads/b3',
  'prunable gitdir file points to non-existent location',
  '',
].join('\n');

describe('worktreeInventory', () => {
  test('includes the main checkout and every linked worktree, marking missing folders', () => {
    expect(worktreeInventory(PORCELAIN)).toEqual([
      { path: '/work/app', gone: false },
      { path: '/work/app-wt1', gone: false },
      { path: '/work/app-wt3', gone: true },
    ]);
  });

  test('a main-only inventory lists that checkout; blocks without paths list nothing', () => {
    expect(worktreeInventory('worktree /work/app\nHEAD 3c10\n')).toEqual([{ path: '/work/app', gone: false }]);
    expect(worktreeInventory('worktree /work/app\n\nHEAD 3c10\nbare\n\nworktree \n')).toEqual([
      { path: '/work/app', gone: false },
    ]);
    expect(worktreeInventory('')).toEqual([]);
  });
});
