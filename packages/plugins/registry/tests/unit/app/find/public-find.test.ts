import { expect, it } from 'bun:test';
import { readLive } from '../../../../app/features/find/find-live.ts';
import { openSharedItem } from '../../../../app/features/find/find-open.ts';
import { fakeMembers, sharedItemFixture } from '../support/shared-screens.ts';

it('lists a followed guest registry as public, online only, and opens its item through the shared sheet', async () => {
  const fixture = await sharedItemFixture();
  const { members } = fakeMembers({ list: async () => [] });
  const sub = {
    kind: 'guest' as const,
    daemonId: fixture.view.manifest!.publisher,
    daemonUrl: 'https://publisher.example.test',
    registryId: fixture.view.registryId,
    ownLabel: 'Public skills',
    followedAt: '2026-12-21T16:00:00Z',
  };
  const guests = {
    list: async () => [sub],
    browse: async () => ({ kind: 'ok' as const, value: fixture.view }),
    openItem: async () => ({
      kind: 'ok' as const,
      value: { opened: fixture.opened, item: fixture.skill, entry: fixture.entries[0]! },
    }),
  };
  const live = await readLive(members, { now: () => 0, guests });
  expect(live.rows).toHaveLength(fixture.entries.length);
  expect(live.rows.every(row => row.item.list.type === 'public')).toBe(true);
  expect(live.lists[0]?.type).toBe('public');
  const target = live.rows[0]!.target;
  expect((await openSharedItem(members, target, guests)).kind).toBe('sheet');
});

it('shows one row when the same registry is both followed and shared with this browser', async () => {
  const fixture = await sharedItemFixture();
  const sub = {
    kind: 'guest' as const,
    daemonId: fixture.identity.daemonId,
    daemonUrl: 'https://publisher.example.test',
    registryId: fixture.view.registryId,
    ownLabel: 'Public skills',
    followedAt: '2026-12-21T16:00:00Z',
  };
  const { members } = fakeMembers({
    list: async () => [{ daemonId: sub.daemonId, ownLabel: 'Member skills', status: 'active' } as never],
    browse: async () => ({ kind: 'ok', value: fixture.browse }),
  });
  const guests = { list: async () => [sub], browse: async () => ({ kind: 'ok' as const, value: fixture.view }) };
  const live = await readLive(members, { now: () => 0, guests });
  expect(live.rows).toHaveLength(fixture.entries.length);
  expect(new Set(live.rows.map(row => row.item.id)).size).toBe(live.rows.length);
});
