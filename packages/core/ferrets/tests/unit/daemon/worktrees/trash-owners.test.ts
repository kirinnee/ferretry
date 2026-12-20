import { expect, test } from 'bun:test';
import { trashOwner } from '../../../../daemon/lib/worktrees/trash-owners.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
const now = Date.parse('2026-12-20T12:00:00.000Z');
const entry = { path: '/work/a', ownerSessionId: 'ended' };
const owner: WorktreeSessionFact = {
  id: 'ended',
  cwd: entry.path,
  mode: 'auto',
  birth: 'agent',
  status: 'stopped',
  finishedAt: new Date(now - 8 * 86400000).toISOString(),
};
test('an old automatic owner may remain archived, and an older stopped neighbor is no live occupant', () => {
  expect(trashOwner(entry, [owner], now)).toEqual(owner);
  expect(trashOwner(entry, [{ ...owner, birth: 'daemon' }], now)?.id).toBe(owner.id);
  expect(trashOwner(entry, [owner, { ...owner, id: 'old-other', cwd: '/work/a/sub' }], now)).toEqual(owner);
  expect(
    trashOwner(entry, [owner, { ...owner, id: 'live-neighbor', cwd: '/work/ab', status: 'running' }], now),
  ).toEqual(owner);
});
test.each([
  { status: 'running' },
  { finishedAt: undefined },
  { finishedAt: 'invalid' },
  { finishedAt: new Date(now - 7 * 86400000).toISOString() },
  { finishedAt: new Date(now + 1).toISOString() },
  { cwd: '/work/elsewhere' },
  { mode: undefined },
  { mode: 'interactive' },
  { birth: 'person' },
  { birth: undefined },
  { machine: 'remote' },
] as const)('refuses unproven owner %j', change => {
  expect(trashOwner(entry, [{ ...owner, ...change }], now)).toBeUndefined();
});
test('missing, purged, duplicate or unreadable owner evidence never grants cleanup', () => {
  expect(trashOwner(entry, [], now)).toBeUndefined();
  expect(trashOwner(entry, undefined, now)).toBeUndefined();
  expect(trashOwner(entry, [owner, owner], now)).toBeUndefined();
  expect(trashOwner({ path: entry.path }, [owner], now)).toBeUndefined();
  expect(trashOwner(entry, [owner], NaN)).toBeUndefined();
});
test.each([
  { status: 'running' },
  { finishedAt: undefined },
  { finishedAt: 'invalid' },
  { finishedAt: new Date(now - 6 * 86400000).toISOString() },
])('live or younger nested occupant %j keeps the folder', change => {
  expect(
    trashOwner(entry, [owner, { ...owner, id: 'another', cwd: '/work/a/nested', ...change }], now),
  ).toBeUndefined();
});
