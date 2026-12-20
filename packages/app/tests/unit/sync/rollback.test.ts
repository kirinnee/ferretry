import { expect, test } from 'bun:test';
import { HeldStores } from '../../../src/storage/held-store.ts';
import { type HeldObject, IndexedDbSyncCache, MemorySyncCache, type SyncCache } from '../../../src/sync/cache.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';
import { fakeIdb } from './fake-idb.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

const version = (seq: number) => ({ epoch: 1, seq });
const row = (seq: number): HeldObject => ({
  id: 'doc:a',
  version: version(seq),
  value: { count: seq },
  asOf: 1,
  usedAt: 1,
  more: false,
  gaps: [],
});

function caches(): SyncCache[] {
  const idb = fakeIdb();
  const stores = new HeldStores(new MemoryHeldBacking(), () => 1);
  return [new MemorySyncCache(), new IndexedDbSyncCache(idb.factory, daemon => stores.for(daemon))];
}

test('a delayed rollback drops a conflicting copy and never replaces it with an older one, in both caches', async () => {
  for (const cache of caches()) {
    await cache.commit('machine', [row(10)], []);
    const delayed = { ...row(4), reset: true as const };
    await cache.commit('machine', [row(11)], []);
    await cache.commit('machine', [delayed], []);
    expect(await cache.load('machine')).toEqual([]);
    await cache.commit('machine', [row(11)], []);
    await cache.commit('machine', [{ ...row(4), reset: true }], []);
    expect(await cache.load('machine')).toEqual([]);
    await cache.commit('machine', [row(4)], []);
    expect((await cache.load('machine'))[0]?.version).toEqual(version(4));
  }
});

test('an intermediate cached version is dropped on rollback conflict and the next idle saves the true row', async () => {
  for (const cache of caches()) {
    await cache.commit('machine', [row(2)], []);
    const transport = new FakeTransport();
    const wake = new ManualWake();
    const store = new SyncStore({
      daemonId: 'machine',
      cache,
      transport,
      timers: new ManualTimers(),
      wake,
      now: () => 1,
      random: () => 1,
    });
    await store.start();
    store.follow('doc:a');
    transport.last.open();
    transport.last.frame({
      t: 'sync-reset',
      object: 'doc:a',
      version: version(3),
      snapshot: { count: 3 },
      more: false,
    });
    wake.fire();
    transport.last.frame({
      t: 'sync-reset',
      object: 'doc:a',
      version: version(1),
      snapshot: { count: 1 },
      more: false,
    });
    await store.flush();
    expect(await cache.load('machine')).toEqual([]);
    transport.last.frame({ t: 'sync-idle', object: 'doc:a', version: version(1) });
    await store.flush();
    expect((await cache.load('machine'))[0]).toMatchObject({ value: { count: 1 }, version: version(1) });
    await store.stop();
  }
});

test.each(['patch', 'idle'] as const)(
  'rollback authority survives a coalesced %s but is not kept after load',
  async op => {
    for (const cache of caches()) {
      await cache.commit('machine', [row(10)], []);
      const transport = new FakeTransport();
      const store = new SyncStore({
        daemonId: 'machine',
        cache,
        transport,
        timers: new ManualTimers(),
        wake: new ManualWake(),
        now: () => 1,
        random: () => 1,
      });
      await store.start();
      store.follow('doc:a');
      transport.last.open();
      transport.last.frame({
        t: 'sync-reset',
        object: 'doc:a',
        version: version(4),
        snapshot: { count: 4 },
        more: false,
      });
      transport.last.frame(
        op === 'idle'
          ? { t: 'sync-idle', object: 'doc:a', version: version(4) }
          : {
              t: 'sync-change',
              object: 'doc:a',
              version: version(5),
              change: { op: 'patch', patch: [{ op: 'replace', path: '/count', value: 5 }] },
            },
      );
      await store.flush();
      expect(await cache.load('machine')).toEqual([]);
      transport.last.frame({ t: 'sync-idle', object: 'doc:a', version: version(op === 'idle' ? 4 : 5) });
      await store.flush();
      const held = (await cache.load('machine'))[0];
      expect(held?.version).toEqual(version(op === 'idle' ? 4 : 5));
      expect(held).not.toHaveProperty('reset');
      await store.stop();
    }
  },
);

test('a resume answer cannot authorize another older reset after its copy has advanced', async () => {
  const cache = new MemorySyncCache();
  await cache.commit('machine', [row(10)], []);
  const transport = new FakeTransport();
  const store = new SyncStore({
    daemonId: 'machine',
    cache,
    transport,
    timers: new ManualTimers(),
    wake: new ManualWake(),
    now: () => 1,
    random: () => 1,
  });
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'doc:a', version: version(4), snapshot: { count: 4 }, more: false });
  transport.last.frame({
    t: 'sync-change',
    object: 'doc:a',
    version: version(5),
    change: { op: 'patch', patch: [{ op: 'replace', path: '/count', value: 5 }] },
  });
  transport.last.frame({ t: 'sync-reset', object: 'doc:a', version: version(3), snapshot: { count: 3 }, more: false });
  expect(store.get('doc:a')?.version).toEqual(version(5));
  await store.stop();
});
