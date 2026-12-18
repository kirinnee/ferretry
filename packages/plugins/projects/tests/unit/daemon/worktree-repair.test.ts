import { describe, expect, test } from 'bun:test';
import { countRepair, linkedWorktrees } from '../../../daemon/lib/worktree-repair.ts';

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

describe('countRepair', () => {
  const asked = ['/work/app-wt1', '/work/app-wt2'];

  test('counts each worktree git fixed once, even when it fixed two things in it', () => {
    const output = [
      'repair: .git file broken: /work/app-wt1',
      'repair: gitdir incorrect: /work/app-wt1',
      'repair: .git file broken: /work/app-wt2',
    ].join('\n');
    expect(countRepair(output, asked, 0)).toEqual({ repaired: 2, left: 0 });
  });

  test('a worktree git could not fix is left, with the ones whose folder was already gone', () => {
    const output = ['repair: .git file broken: /work/app-wt1', 'error: not a valid path: /work/app-wt2'].join('\n');
    expect(countRepair(output, asked, 1)).toEqual({ repaired: 1, left: 2 });
  });

  test('a worktree that needed nothing is neither repaired nor left, and a line about no asked path is ignored', () => {
    expect(countRepair('error: something else: /elsewhere\n', asked, 0)).toEqual({ repaired: 0, left: 0 });
    expect(countRepair('', asked, 0)).toEqual({ repaired: 0, left: 0 });
  });

  test('a worktree both repaired and reported is repaired, not left', () => {
    const output = ['repair: .git file broken: /work/app-wt1', 'error: gitdir unreadable: /work/app-wt1'].join('\n');
    expect(countRepair(output, ['/work/app-wt1'], 0)).toEqual({ repaired: 1, left: 0 });
  });
});
