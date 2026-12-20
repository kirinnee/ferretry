import { expect, test } from 'bun:test';
import { type HeldObject, MemorySyncCache } from '../../../src/sync/cache.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

const row: HeldObject = {
  id: 'fleet:rows',
  version: { epoch: 1, seq: 3 },
  value: { alpha: { state: 'working' } },
  asOf: 100,
  more: false,
  gaps: [],
  usedAt: 100,
};

function rig(cache = new MemorySyncCache()) {
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const store = new SyncStore({
    daemonId: 'machine',
    cache,
    transport,
    timers,
    wake: new ManualWake(),
    now: () => 200,
    random: () => 1,
  });
  return { store, transport, timers };
}

test('cold follow keeps its followers and hydrates the saved copy before its first subscribe', async () => {
  const cache = new MemorySyncCache();
  await cache.commit('machine', [row], []);
  const { store, transport } = rig(cache);
  const starting = store.start();
  const leave = store.follow(row.id);
  await starting;
  expect(store.get(row.id)).toMatchObject({ status: 'stale', value: row.value, version: row.version });
  transport.last.open();
  expect(JSON.parse(transport.last.sent[0]!)).toEqual({
    t: 'sync-subscribe',
    objects: [{ id: row.id, from: row.version }],
  });
  leave();
  expect(JSON.parse(transport.last.sent.at(-1)!)).toEqual({ t: 'sync-unsubscribe', objects: [row.id] });
  await store.stop();
});

test('a slow cache holds the first dial for at most 300 ms and can still fill a blank followed copy', async () => {
  const cache = new MemorySyncCache();
  let loaded!: (rows: readonly HeldObject[]) => void;
  cache.load = () =>
    new Promise(resolve => {
      loaded = resolve;
    });
  const { store, transport, timers } = rig(cache);
  const starting = store.start();
  store.follow(row.id);
  timers.advance(299);
  expect(transport.links).toHaveLength(0);
  timers.advance(1);
  await starting;
  transport.last.open();
  expect(JSON.parse(transport.last.sent[0]!).objects[0].from).toBe('none');
  loaded([row]);
  await Promise.resolve();
  await Promise.resolve();
  expect(store.get(row.id)).toMatchObject({ status: 'stale', value: row.value, version: row.version });
  expect(JSON.parse(transport.last.sent.at(-1)!).objects[0].from).toEqual(row.version);
  await store.stop();
  expect(timers.pending).toBe(0);
});

test('a late cache read cannot replace a daemon answer or cross a stopped start', async () => {
  const cache = new MemorySyncCache();
  const loads: ((rows: readonly HeldObject[]) => void)[] = [];
  cache.load = () =>
    new Promise(resolve => {
      loads.push(resolve);
    });
  const { store, transport, timers } = rig(cache);
  const first = store.start();
  store.follow(row.id);
  await store.stop();
  const second = store.start();
  loads[0]!([row]);
  await first;
  expect(transport.links).toHaveLength(0);
  timers.advance(300);
  await second;
  transport.last.open();
  transport.last.frame({
    t: 'sync-reset',
    object: row.id,
    version: { epoch: 1, seq: 4 },
    snapshot: 'current',
    more: false,
  });
  loads[1]!([row]);
  await Promise.resolve();
  expect(store.get(row.id)).toMatchObject({ value: 'current', version: { epoch: 1, seq: 4 } });
  await store.stop();
});
