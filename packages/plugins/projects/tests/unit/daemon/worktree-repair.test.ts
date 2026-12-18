import { describe, expect, test } from 'bun:test';
import { linkedWorktrees } from '../../../daemon/lib/worktree-repair.ts';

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

describe('linkedWorktrees', () => {
  test('lists the linked worktrees after the main checkout, and marks the ones whose folder is gone', () => {
    expect(linkedWorktrees(PORCELAIN)).toEqual([
      { path: '/work/app-wt1', gone: false },
      { path: '/work/app-wt3', gone: true },
    ]);
  });

  test('a repository with no linked worktree, and a block that names no folder, list nothing', () => {
    expect(linkedWorktrees('worktree /work/app\nHEAD 3c10\n')).toEqual([]);
    expect(linkedWorktrees('worktree /work/app\n\nHEAD 3c10\nbare\n\nworktree \n')).toEqual([]);
    expect(linkedWorktrees('')).toEqual([]);
  });
});
