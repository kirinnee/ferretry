import { expect, test } from 'bun:test';
import { fyRmFolder, localLiveFerrets } from '../../daemon/adapters/fy-rm-folder.ts';

const row = {
  path: '/work',
  origin: 'managed' as const,
  branch: 'work',
  repositoryRoot: '/repo',
  commonDirectory: '/repo/.git',
  relativeCwd: '',
  createdAt: '2026-12-01T00:00:00.000Z',
  initialHead: 'a',
  branchPreexisted: false,
};
test('Ferrets must prove a current canonical work folder and its finished managed record', async () => {
  const ferrets = { workFolder: async () => ({ folder: '/work' }), managedWorktrees: async () => [row] };
  expect(await fyRmFolder(ferrets)('s1')).toBe('/work');
  for (const changed of [
    { ...row, origin: 'adopted' as const },
    { ...row, path: '/other' },
    { ...row, removedAt: '2026-12-02T00:00:00.000Z' },
    { ...row, unresolved: 'creating' },
  ])
    expect(await fyRmFolder({ ...ferrets, managedWorktrees: async () => [changed] })('s1')).toBeUndefined();
});
test('absent, unreadable or unavailable folder and worktree reads never invent a folder', async () => {
  const failed = async (): Promise<never> => {
    throw new Error('unreadable');
  };
  const ferrets = { workFolder: async () => ({ folder: '/work' }), managedWorktrees: async () => [row] };
  for (const patch of [
    { workFolder: failed },
    { workFolder: async () => undefined },
    { managedWorktrees: undefined },
    { managedWorktrees: failed },
    { managedWorktrees: async () => [] },
  ])
    expect(await fyRmFolder({ ...ferrets, ...patch })('s1')).toBeUndefined();
});
test('a live linked-host row is never a live local ferret, even beside a live local one', async () => {
  const ferrets = {
    list: async () => [
      { id: 'local', machine: undefined },
      { id: 'remote', machine: 'host-b' },
    ],
  };
  expect(await localLiveFerrets(ferrets as never)()).toEqual(['local']);
});
