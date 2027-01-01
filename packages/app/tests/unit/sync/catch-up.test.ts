import { expect, test } from 'bun:test';
import { MemorySyncCache } from '../../../src/sync/cache.ts';
import { CATCH_UP_TELL_MS } from '../../../src/sync/limits.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

const ID = 'conversation:a';
const v = (seq: number, epoch = 1) => ({ epoch, seq });
const upTo = (last: number) => Array.from({ length: last }, (_, at) => at + 1);

/** A list of one row, held from before, followed again on an open link. `told`: the rows a screen was told of, each time it was told. */
async function rig() {
  const cache = new MemorySyncCache();
  await cache.commit('d1', [{ id: ID, version: v(1), value: [1], asOf: 1, more: false, gaps: [], usedAt: 1 }], []);
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const store = new SyncStore({
    daemonId: 'd1',
    transport,
    cache,
    timers,
    wake: new ManualWake(),
    now: () => 1000,
    random: () => 1,
  });
  await store.start();
  store.follow(ID);
  transport.last.open();
  const told: unknown[] = [];
  store.subscribe(() => told.push(store.get(ID)?.value));
  const row = (seq: number) =>
    transport.last.frame({ t: 'sync-change', object: ID, version: v(seq), change: { op: 'append', items: [seq] } });
  const idle = (seq: number) => transport.last.frame({ t: 'sync-idle', object: ID, version: v(seq) });
  const asked = () => JSON.parse(transport.last.sent.at(-1) ?? '{}').objects;
  return { store, transport, timers, told, row, idle, asked };
}

test('a hundred missed rows are told once, when the daemon says it is caught up', async () => {
  // Arrange
  const { store, told, row, idle } = await rig();
  // Act
  for (const seq of upTo(101).slice(1)) row(seq);
  // Assert: held already, told of nothing yet.
  expect(store.get(ID)).toMatchObject({ status: 'live', value: upTo(101), version: v(101) });
  expect(told).toEqual([]);
  idle(101);
  expect(told).toEqual([upTo(101)]);
  // From here on each row is told as it comes.
  row(102);
  row(103);
  expect(told.slice(1)).toEqual([upTo(102), upTo(103)]);
});

test('a slow link shows what has come so far, not nothing until the end', async () => {
  const { timers, told, row, idle } = await rig();
  row(2);
  row(3);
  timers.advance(CATCH_UP_TELL_MS - 1);
  expect(told).toEqual([]);
  timers.advance(1);
  expect(told).toEqual([upTo(3)]);
  row(4);
  timers.advance(CATCH_UP_TELL_MS);
  expect(told).toEqual([upTo(3), upTo(4)]);
  idle(4);
  timers.advance(CATCH_UP_TELL_MS * 4);
  expect(told).toEqual([upTo(3), upTo(4), upTo(4)]);
});

test('a link lost in the middle: what came is told at once, and the rest is asked for from there, each row once', async () => {
  const { store, transport, timers, told, row, idle, asked } = await rig();
  row(2);
  row(3);
  transport.last.drop('lost');
  expect(told).toEqual([upTo(3)]);
  expect(store.get(ID)?.status).toBe('stale');
  timers.advance(1000);
  transport.last.open();
  expect(asked()).toEqual([{ id: ID, from: v(3) }]);
  told.length = 0;
  // One the daemon had sent before comes again, and one more row is written while the rest is on its way.
  for (const seq of [3, 4, 5]) row(seq);
  expect(told).toEqual([]);
  idle(5);
  row(6);
  expect(told).toEqual([upTo(5), upTo(6)]);
  expect(store.get(ID)?.version).toEqual(v(6));
});

test('a stated hole between two runs is kept, and told with them', async () => {
  const { store, transport, told, row, idle } = await rig();
  row(2);
  transport.last.frame({ t: 'sync-change', object: ID, version: v(3), change: { op: 'gap', reason: 'reconnect' } });
  row(4);
  expect(told).toEqual([]);
  idle(4);
  expect(told).toEqual([[1, 2, 4]]);
  expect(store.get(ID)?.gaps).toEqual(['reconnect']);
});

test('a change the copy can not take is told at once, and the fresh page ends the wait', async () => {
  const { store, transport, told, row, asked } = await rig();
  row(2);
  transport.last.frame({ t: 'sync-change', object: ID, version: v(9, 2), change: { op: 'append', items: [9] } });
  expect(told).toEqual([[1, 2]]);
  expect(store.get(ID)?.status).toBe('stale');
  expect(asked()).toEqual([{ id: ID, from: 'none' }]);
  transport.last.frame({ t: 'sync-reset', object: ID, version: v(9, 2), snapshot: [7, 8, 9], more: true });
  expect(told).toEqual([
    [1, 2],
    [7, 8, 9],
  ]);
  transport.last.frame({ t: 'sync-change', object: ID, version: v(10, 2), change: { op: 'append', items: [10] } });
  expect(told.at(-1)).toEqual([7, 8, 9, 10]);
});

test('a store that is closed tells nobody what it was still holding back', async () => {
  const { store, timers, told, row } = await rig();
  row(2);
  await store.dispose();
  const before = told.length;
  timers.advance(CATCH_UP_TELL_MS * 2);
  expect(told).toHaveLength(before);
});
