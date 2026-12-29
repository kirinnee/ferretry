/**
 * THE GENERAL PLACES ON A COMPOSED DAEMON: a plugin nobody knows contributes to `places`, and another plugin reads it through the port. The same
 * read without that plugin has nothing to say.
 */
import { expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { definePlugin, implementDaemon, type Needer } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { Places, PlacesPort, type PlaceSource } from '../../../contract/index.ts';
import asks from '../../../daemon/index.ts';
import { ownerAdmission } from '../../support/daemon/owner-admission.ts';

const F12 = { kind: 'task', id: 'F12' } as const;
const shelf: PlaceSource = {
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

test('another plugin reads what a plugin adds, and nothing once it is off', async () => {
  const on = await world([shelves]);
  try {
    const places = on.provided(PlacesPort, reader);
    expect(await places.border(F12, 'work')).toBe('Stay on the shelf Tea.');
    expect(await places.border(F12, 'review')).toBeUndefined();
  } finally {
    await on.stop();
  }
  const off = await world([]);
  try {
    expect(await off.provided(PlacesPort, reader).border(F12, 'work')).toBeUndefined();
  } finally {
    await off.stop();
  }
});
