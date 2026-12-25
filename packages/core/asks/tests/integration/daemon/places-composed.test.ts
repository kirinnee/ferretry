/**
 * THE GENERAL PLACES ON A COMPOSED DAEMON: a plugin nobody knows contributes to `places`; the pages read what it adds over HTTP and another
 * plugin reads it through the port. The same requests without that plugin answer with nothing.
 */
import { expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon, type Needer } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { placeKey, Places, PlacesPort, type PlaceSource } from '../../../contract/index.ts';
import asks from '../../../daemon/index.ts';
import { ownerAdmission } from '../../support/daemon/owner-admission.ts';

const F12 = { kind: 'task', id: 'F12' } as const;
const shelf: PlaceSource = {
  tags: async things =>
    new Map(
      things
        .filter(({ id }) => id === 'F12')
        .map(thing => [placeKey(thing), { text: 'Tea', means: 'On the shelf Tea' }]),
    ),
  segment: async ({ id }) =>
    id === 'F12' ? { title: 'Shelf', lines: [{ text: 'Stands on Tea', opens: '/shelves/tea' }] } : undefined,
  border: async (_thing, reader) => (reader === 'work' ? 'Stay on the shelf Tea.' : undefined),
};
const shelves = implementDaemon(
  definePlugin({
    id: 'shelves',
    title: 'Shelves (made up)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Places }] },
  }),
  { build: () => ({ hooks: { places: () => [{ id: 'shelves', item: shelf }] } }) },
);
const reader: Needer = { id: 'board', permissions: {}, ownedSecretReferences: () => new Set() };

const world = async (plugins: readonly unknown[]) =>
  await testHost({
    plugins: [asks, ...plugins] as never,
    gate: ownerAdmission(),
    fakes: { gate: new FakeGate() },
    everyDirectory: true,
  });

test('a page and another plugin read what a plugin adds, and nothing once it is off', async () => {
  const on = await world([shelves]);
  try {
    const rows = await on.request('GET', '/v1/places/tags', { query: { on: ['task:F12', 'topic:A3'] } });
    expect([rows.status, rows.json()]).toEqual([
      200,
      { tags: { 'task:F12': [{ text: 'Tea', means: 'On the shelf Tea', by: 'shelves' }] } },
    ]);
    const page = await on.request('GET', '/v1/places/task/F12');
    expect(page.json()).toEqual({
      tags: [{ text: 'Tea', means: 'On the shelf Tea', by: 'shelves' }],
      segments: [{ title: 'Shelf', lines: [{ text: 'Stands on Tea', opens: '/shelves/tea' }], by: 'shelves' }],
    });
    const places = on.provided(PlacesPort, reader);
    expect(await places.border(F12, 'work')).toBe('Stay on the shelf Tea.');
    expect(await places.border(F12, 'review')).toBeUndefined();
    expect((await on.request('GET', '/v1/places/shelf/F12')).status).toBe(400);
  } finally {
    await on.stop();
  }
  const off = await world([]);
  try {
    expect((await off.request('GET', '/v1/places/tags', { query: { on: 'task:F12' } })).json()).toEqual({ tags: {} });
    expect((await off.request('GET', '/v1/places/task/F12')).json()).toEqual({ tags: [], segments: [] });
    expect(await off.provided(PlacesPort, reader).border(F12, 'work')).toBeUndefined();
  } finally {
    await off.stop();
  }
});
