import { describe, expect, it } from 'bun:test';
import { worktreePortFor } from '../../../../daemon/features/worktrees.feature.ts';

const whole = {
  repoWorktrees: async () => ({ commonDirectory: '/r/.git', worktrees: [], total: 0, truncated: false }),
  checkWorktreeRemoval: async () => ({ removable: false, path: '/w', branch: 'b', blockers: [] }),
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

  it('gives every other plugin the reads and no removal at all', () => {
    for (const needer of ['board', 'pulls', 'mcp'])
      expect(Object.keys(worktreePortFor(needer, whole)).sort()).toEqual(['checkWorktreeRemoval', 'repoWorktrees']);
  });
});
