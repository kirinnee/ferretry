import { describe, expect, it } from 'bun:test';
import { scratchFolderLease, worktreePortFor } from '../../../../daemon/features/worktrees.feature.ts';
import { FerretFolderGuard } from '../../../../daemon/lib/worktrees/ferret-folders.ts';

const whole = {
  withFolderLease: async (_path: string, move: () => Promise<void>) => await move(),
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
    expect(Object.keys(tidy).sort()).toEqual([
      'checkWorktreeRemoval',
      'removeWorktree',
      'repoWorktrees',
      'withFolderLease',
    ]);
    expect(Object.keys(projects).sort()).toEqual(['checkWorktreeRemoval', 'removeProjectWorktree', 'repoWorktrees']);
  });

  it('gives every other plugin the reads and no removal at all', () => {
    for (const needer of ['board', 'pulls', 'mcp'])
      expect(Object.keys(worktreePortFor(needer, whole)).sort()).toEqual(['checkWorktreeRemoval', 'repoWorktrees']);
  });
});

it('holds the existing lease only for a resolved child, including callback failures', async () => {
  const events: string[] = [];
  const root = {
    resolve: (path: string) =>
      path === 'outside' ? { ok: false, error: 'outside' } : { ok: true, value: path === '' ? '/wt' : '/wt/child' },
  } as never;
  const f = {
    relocations: { assertFolder: (path: string) => events.push(`fence:${path}`) },
    service: {
      withWorktreeMove: async (path: string, move: () => Promise<void>) => {
        events.push(`lease:${path}`);
        try {
          await move();
        } finally {
          events.push('release');
        }
      },
    },
  } as never;
  await scratchFolderLease(root, f, 'child', async () => {
    events.push('move');
  });
  expect(events).toEqual(['fence:/wt/child', 'lease:/wt/child', 'move', 'release']);
  await expect(
    scratchFolderLease(root, f, 'child', async () => {
      throw new Error('refused');
    }),
  ).rejects.toThrow('refused');
  events.length = 0;
  for (const path of ['', 'outside'])
    await expect(
      scratchFolderLease(root, f, path, async () => {
        events.push('must not move');
      }),
    ).rejects.toThrow('child');
  expect(events).toEqual([]);
});

it('the scoped port keeps a new start outside the rename and releases admission afterwards', async () => {
  const guard = new FerretFolderGuard();
  const root = { resolve: (path: string) => ({ ok: true, value: path === '' ? '/wt' : '/wt/f1' }) } as never;
  const f = { relocations: { assertFolder: () => {} }, service: { withWorktreeMove: guard.move.bind(guard) } } as never;
  await scratchFolderLease(root, f, '/wt/f1', async () => {
    expect(
      await guard.launch(
        '/wt/f1/child',
        () => 'refused',
        async () => 'launched',
      ),
    ).toBe('refused');
  });
  expect(
    await guard.launch(
      '/wt/f1/child',
      () => 'refused',
      async () => 'launched',
    ),
  ).toBe('launched');
});
