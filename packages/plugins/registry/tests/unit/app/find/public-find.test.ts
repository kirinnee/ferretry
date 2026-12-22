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

it('keeps a valid membership usable when a followed public registry becomes private', async () => {
  const fixture = await sharedItemFixture();
  const sub = {
    kind: 'guest' as const,
    daemonId: fixture.identity.daemonId,
    daemonUrl: 'https://publisher.example.test',
    registryId: fixture.view.registryId,
    ownLabel: 'Public skills',
    followedAt: '2026-12-21T16:00:00Z',
  };
  const shown = { opened: fixture.opened, item: fixture.skill, entry: fixture.entries[0]! };
  const { members } = fakeMembers({
    list: async () => [{ daemonId: sub.daemonId, ownLabel: 'Member skills', status: 'active' } as never],
    browse: async () => ({ kind: 'ok', value: fixture.browse }),
    openItem: async () => ({ kind: 'ok', value: shown }),
  });
  const guests = {
    list: async () => [sub],
    browse: async () => ({
      kind: 'failed' as const,
      problem: { kind: 'gone' as const, sentence: 'This registry is not available.' },
    }),
    openItem: async () => ({ kind: 'ok' as const, value: shown }),
  };
  expect(
    (
      await openSharedItem(
        members,
        {
          sheet: 'shared-item',
          publisher: sub.daemonId,
          registryId: sub.registryId,
          itemId: fixture.skill.itemId,
          version: 1,
        },
        guests,
      )
    ).kind,
  ).toBe('sheet');
});

it('names a public registry that fails or is late without returning a saved copy', async () => {
  const { members } = fakeMembers({ list: async () => [] });
  const sub = {
    kind: 'guest' as const,
    daemonId: `fy_daemon_${'a'.repeat(43)}`,
    daemonUrl: 'https://publisher.example.test',
    registryId: 'public-one',
    ownLabel: '',
    followedAt: '2026-12-21T16:00:00Z',
  };
  const failed = await readLive(members, {
    now: () => 0,
    guests: {
      list: async () => [sub],
      browse: async () => {
        throw new Error('offline');
      },
    },
  });
  expect(failed.rows).toEqual([]);
  expect(failed.lists[0]).toMatchObject({
    type: 'public',
    state: 'failed',
    name: 'Public registry',
    note: 'This registry is not available.',
  });
  const late = await readLive(members, {
    now: () => 0,
    timeoutMs: 1,
    guests: { list: async () => [sub], browse: () => new Promise(() => {}) },
  });
  expect(late.rows).toEqual([]);
  expect(late.lists[0]?.state).toBe('late');
  const noList = await readLive(members, {
    now: () => 0,
    timeoutMs: 1,
    guests: {
      list: () => new Promise(() => {}),
      browse: async () => {
        throw new Error('must not read');
      },
    },
  });
  expect(noList.rows).toEqual([]);
  expect(noList.lists).toEqual([]);
});

it('allows a refused member to open a followed public registry and refuses a missing guest item plainly', async () => {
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
    list: async () => [{ daemonId: sub.daemonId, ownLabel: 'Member skills' } as never],
    browse: async () => ({ kind: 'refused' }),
  });
  const guests = {
    list: async () => [sub],
    browse: async () => ({ kind: 'ok' as const, value: fixture.view }),
    openItem: async () => ({
      kind: 'ok' as const,
      value: { opened: fixture.opened, item: fixture.skill, entry: fixture.entries[0]! },
    }),
  };
  const target = {
    sheet: 'shared-item' as const,
    publisher: sub.daemonId,
    registryId: sub.registryId,
    itemId: fixture.skill.itemId,
    version: 1,
  };
  expect((await openSharedItem(members, target, guests)).kind).toBe('sheet');
  const missing = await openSharedItem(members, { ...target, itemId: 'missing' }, guests);
  expect(missing).toMatchObject({ kind: 'sentence', sentence: 'That registry no longer lists this item.' });
});

it('keeps the offline warning when another subscription answers the same registry live', async () => {
  const fixture = await sharedItemFixture();
  const { members } = fakeMembers({
    list: async () => [
      { daemonId: 'one', ownLabel: 'Online', status: 'active' } as never,
      { daemonId: 'slow', ownLabel: 'Offline', status: 'active' } as never,
    ],
    browse: async sub =>
      sub.daemonId === 'slow' ? await new Promise(() => {}) : { kind: 'ok', value: fixture.browse },
    savedBrowse: async () => ({ kind: 'ok', value: { registries: [{ ...fixture.view, offline: true }] } }),
  });
  const live = await readLive(members, {
    now: () => 0,
    timeoutMs: 1,
    guests: {
      list: async () => [],
      browse: async () => {
        throw new Error('not followed');
      },
    },
  });
  expect(live.rows).toHaveLength(fixture.entries.length);
  expect(live.lists.some(list => list.note !== undefined)).toBe(true);
});

it('keeps an unavailable public item out of the review sheet', async () => {
  const fixture = await sharedItemFixture();
  const { members } = fakeMembers({ list: async () => [] });
  const sub = {
    kind: 'guest' as const,
    daemonId: fixture.identity.daemonId,
    daemonUrl: 'https://publisher.example.test',
    registryId: fixture.view.registryId,
    ownLabel: 'Public skills',
    followedAt: '2026-12-21T16:00:00Z',
  };
  const guests = {
    list: async () => [sub],
    browse: async () => ({ kind: 'ok' as const, value: fixture.view }),
    openItem: async () => ({
      kind: 'failed' as const,
      problem: { kind: 'gone' as const, sentence: 'This registry is not available.' },
    }),
  };
  const opened = await openSharedItem(
    members,
    {
      sheet: 'shared-item',
      publisher: sub.daemonId,
      registryId: sub.registryId,
      itemId: fixture.skill.itemId,
      version: 1,
    },
    guests,
  );
  expect(opened).toEqual({ kind: 'sentence', sentence: 'This registry is not available.' });
});
