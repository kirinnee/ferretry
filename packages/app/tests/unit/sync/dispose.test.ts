import { expect, test } from 'bun:test';
import { type HeldObject, MemorySyncCache } from '../../../src/sync/cache.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

const row: HeldObject = {
  id: 'doc:a',
  version: { epoch: 1, seq: 1 },
  value: 'saved',
  asOf: 1,
  usedAt: 1,
  more: false,
  gaps: [],
};
function rig(cache = new MemorySyncCache(), wipes = new Set<() => void>()) {
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const wake = new ManualWake();
  const store = new SyncStore({
    daemonId: 'machine',
    cache,
    transport,
    timers,
    wake,
    now: () => 1,
    random: () => 1,
    wiped: listener => {
      wipes.add(listener);
      return () => {
        wipes.delete(listener);
      };
    },
  });
  return { store, transport, timers, wake, wipes, cache };
}
const reset = (seq: number) => ({
  t: 'sync-reset',
  object: row.id,
  version: { epoch: 1, seq },
  snapshot: `value-${seq}`,
  more: false,
});

test('twenty replacements leave only the current store listening for wipes', async () => {
  const wipes = new Set<() => void>();
  let held = rig(undefined, wipes);
  for (let index = 0; index < 20; index += 1) {
    await held.store.dispose();
    held = rig(undefined, wipes);
    expect(wipes.size).toBe(1);
  }
  await held.store.dispose();
  expect(wipes.size).toBe(0);
});

test('dispose drops unwritten memory and echoes, cancels everything, and keeps the cache untouched', async () => {
  const { store, transport, cache, timers, wake, wipes } = rig();
  await cache.commit('machine', [row], []);
  await store.start();
  store.follow(row.id);
  transport.last.open();
  const old = transport.last;
  old.frame(reset(2));
  store.echo.begin('r1', 'send', row.id, 'invented pending text');
  await store.dispose();
  expect(store.get(row.id)).toBeUndefined();
  expect(store.echo.entries()).toEqual([]);
  expect(store.connection()).toBe('offline');
  expect(timers.pending).toBe(0);
  expect(wake.listeners.size).toBe(0);
  expect(wipes.size).toBe(0);
  expect(await cache.load('machine')).toEqual([row]);
  old.frame(reset(3));
  store.follow(row.id)();
  await store.start();
  store.retry();
  await store.flush();
  await store.forget();
  await store.dispose();
  expect(store.get(row.id)).toBeUndefined();
  expect(transport.links).toHaveLength(1);
  expect(await cache.load('machine')).toEqual([row]);
});

test('dispose invalidates a slow read and settles its start without any dial', async () => {
  const cache = new MemorySyncCache();
  let loaded!: (rows: readonly HeldObject[]) => void;
  cache.load = () =>
    new Promise(resolve => {
      loaded = resolve;
    });
  const { store, transport, timers } = rig(cache);
  const starting = store.start();
  store.follow(row.id);
  await store.dispose();
  loaded([row]);
  await starting;
  expect(store.get(row.id)).toBeUndefined();
  expect(transport.links).toHaveLength(0);
  expect(timers.pending).toBe(0);
});

test('dispose waits for a write already in flight and discards the queued follow-up', async () => {
  const cache = new MemorySyncCache();
  const commit = cache.commit.bind(cache);
  let written!: () => void;
  let commits = 0;
  cache.commit = async (daemon, rows, drop, keep) => {
    commits += 1;
    await new Promise<void>(resolve => {
      written = resolve;
    });
    await commit(daemon, rows, drop, keep);
  };
  const { store, transport, timers } = rig(cache);
  await store.start();
  store.follow(row.id);
  transport.last.open();
  transport.last.frame(reset(1));
  const flushing = store.flush();
  await Promise.resolve();
  transport.last.frame(reset(2));
  const disposing = store.dispose();
  written();
  await Promise.all([flushing, disposing]);
  expect(commits).toBe(1);
  expect((await cache.load('machine'))[0]?.version.seq).toBe(1);
  expect(store.get(row.id)).toBeUndefined();
  expect(timers.pending).toBe(0);
});

test('a released view listener receives no later echo or connection notifications', async () => {
  const { store, transport } = rig();
  let calls = 0;
  const release = store.subscribe(() => {
    calls += 1;
  });
  store.echo.begin('first', 'send', row.id, 'invented first text');
  expect(calls).toBe(1);
  release();
  store.echo.begin('second', 'send', row.id, 'invented second text');
  await store.start();
  transport.last.open();
  await store.dispose();
  expect(calls).toBe(1);
});

test('a failed disk wipe still drops memory and permits the new generation to be confirmed', async () => {
  const cache = new MemorySyncCache();
  cache.wipe = async () => {
    throw new Error('invented disk wipe failure');
  };
  const { store, transport, wipes } = rig(cache);
  await store.start();
  store.follow(row.id);
  transport.last.open();
  transport.last.frame(reset(1));
  await store.flush();
  store.echo.begin('pending', 'send', row.id, 'invented text before wipe');
  for (const wipe of [...wipes]) wipe();
  expect(store.get(row.id)).toMatchObject({ generation: 1, status: 'loading', value: undefined });
  expect(store.echo.entries()).toEqual([]);
  await expect(store.flush()).resolves.toBeUndefined();
  transport.last.open();
  transport.last.frame(reset(2));
  await store.flush();
  expect(store.get(row.id)).toMatchObject({ generation: 1, status: 'live', value: 'value-2' });
  expect((await cache.load('machine'))[0]?.value).toBe('value-2');
  await store.dispose();
});

test('a wipe callback already queued before disposal cannot clear the saved copy afterwards', async () => {
  const { store, cache, wipes } = rig();
  await cache.commit('machine', [row], []);
  const lateWipe = [...wipes][0]!;
  await store.dispose();
  lateWipe();
  await store.flush();
  expect(await cache.load('machine')).toEqual([row]);
});
