import { describe, expect, it } from 'bun:test';
import { RunWorktreeRequestSchema } from '../../../../contract/index.ts';
import { worktreePortFor } from '../../../../daemon/features/worktrees.feature.ts';

const whole = {
  repoWorktrees: async () => ({ commonDirectory: '/r/.git', worktrees: [], total: 0, truncated: false }),
  checkWorktreeRemoval: async () => ({ removable: false, path: '/w', branch: 'b', blockers: [] }),
  createRunWorktree: async () => ({ worktree: {}, cwd: '/w' }),
  removeWorktree: async () => ({ path: '/w', branch: 'b', branchRetained: true, removedAt: 'now', branchBlockers: [] }),
  removeProjectWorktree: async () => ({
    path: '/w',
    branch: 'b',
    branchRetained: true,
    removedAt: 'now',
    branchBlockers: [],
  }),
} as never;

describe('who is handed a worktree removal', () => {
  it('gives Tidy its guarded removal and Projects its own, and each only that one', () => {
    const tidy = worktreePortFor('tidy', whole);
    const projects = worktreePortFor('projects', whole);
    expect(Object.keys(tidy).sort()).toEqual(['checkWorktreeRemoval', 'removeWorktree', 'repoWorktrees']);
    expect(Object.keys(projects).sort()).toEqual(['checkWorktreeRemoval', 'removeProjectWorktree', 'repoWorktrees']);
  });

  it('lets Loops alone make a worktree for a run, and remove none', () => {
    expect(Object.keys(worktreePortFor('loops', whole)).sort()).toEqual([
      'checkWorktreeRemoval',
      'createRunWorktree',
      'repoWorktrees',
    ]);
    expect('createRunWorktree' in worktreePortFor('loops', {})).toBe(false);
  });

  it('gives every other plugin the reads, no removal and no making at all', () => {
    for (const needer of ['board', 'pulls', 'mcp'])
      expect(Object.keys(worktreePortFor(needer, whole)).sort()).toEqual(['checkWorktreeRemoval', 'repoWorktrees']);
  });
});

describe('what a worktree for a run may ask for', () => {
  const request = { sourcePath: '/w/p', branch: 'fy/f2-v1', group: 'p-1a2b' };

  it('names its repository, its branch and its project’s group, and nothing that says where it goes', () => {
    expect(RunWorktreeRequestSchema.parse(request)).toEqual({ ...request, base: { kind: 'auto' } });
    const { group: _none, ...ungrouped } = request;
    expect(RunWorktreeRequestSchema.safeParse(ungrouped).success).toBe(false);
    for (const group of ['..', 'a/b', '/etc', ''])
      expect(RunWorktreeRequestSchema.safeParse({ ...request, group }).success).toBe(false);
    for (const more of [{ path: '/etc' }, { sessionId: 'lead' }])
      expect(RunWorktreeRequestSchema.safeParse({ ...request, ...more }).success).toBe(false);
  });
});
