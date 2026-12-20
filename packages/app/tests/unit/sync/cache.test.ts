import { expect, test } from 'bun:test';
import { HeldStores } from '../../../src/storage/held-store.ts';
import {
  evictedRows,
  type HeldObject,
  IndexedDbSyncCache,
  MemorySyncCache,
  supersedes,
} from '../../../src/sync/cache.ts';
import { MAX_HELD_BYTES, MAX_HELD_ROWS } from '../../../src/sync/limits.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';
import { fakeIdb } from './fake-idb.ts';

const row = (id: string, seq: number, extra: Partial<HeldObject> = {}): HeldObject => ({
  id,
  version: { epoch: 1, seq },
  value: { seq },
  asOf: seq,
  more: false,
  gaps: [],
  usedAt: seq,
  ...extra,
});

function rig() {
  const idb = fakeIdb();
  const backing = new MemoryHeldBacking();
  const stores = new HeldStores(backing, () => 1);
  const cache = new IndexedDbSyncCache(idb.factory, daemon => stores.for(daemon));
  return { idb, backing, stores, cache };
}

test('the memory cache keeps one daemon apart from another, commits rows and drops together, and wipes', async () => {
  const cache = new MemorySyncCache();
  await cache.commit('d1', [row('a:1', 1), row('a:2', 2)], []);
  await cache.commit('d2', [row('a:1', 9)], []);
  await cache.commit('d1', [row('a:3', 3)], ['a:1']);
  expect((await cache.load('d1')).map(held => held.id)).toEqual(['a:2', 'a:3']);
  expect((await cache.load('d2')).map(held => held.version.seq)).toEqual([9]);
  await cache.wipe('d1');
  expect(await cache.load('d1')).toEqual([]);
  expect(await cache.load('nobody')).toEqual([]);
});

test('the IndexedDB cache writes the value and its version as one sealed row, per daemon, and reads them back whole', async () => {
  const { idb, cache } = rig();
  await cache.commit('d1', [row('a:1', 1), row('a:2', 2)], []);
  await cache.commit('d2', [row('a:1', 9)], []);
  await cache.commit('d1', [row('a:3', 3)], ['a:2']);
  expect(idb.rows('fy-sync', 'rows').size).toBe(3);
  const loaded = await cache.load('d1');
  expect(loaded.map(held => [held.id, held.version.seq, held.value, held.more, held.gaps])).toEqual([
    ['a:1', 1, { seq: 1 }, false, []],
    ['a:3', 3, { seq: 3 }, false, []],
  ]);
  expect((await cache.load('d2')).map(held => held.id)).toEqual(['a:1']);
});

test('a row another page wrote, in another shape, for another daemon or with a version that is not its own, is a miss', async () => {
  const { idb, cache } = rig();
  await cache.commit('d1', [row('a:1', 1)], []);
  const table = idb.rows('fy-sync', 'rows');
  const [genuine] = [...table.values()] as { key: string }[];
  table.set('bare', { key: 'bare' });
  table.set('other-format', { ...genuine, key: 'other-format', format: 2 });
  table.set('lying', { ...genuine, key: 'lying', seq: 99 });
  expect((await cache.load('d1')).map(held => held.id)).toEqual(['a:1']);
  expect(await cache.load('d9')).toEqual([]);
});

test('a version written beside a sealed row that disagrees with the one inside is a miss', async () => {
  const { idb, cache } = rig();
  await cache.commit('d1', [row('a:1', 1)], []);
  const table = idb.rows('fy-sync', 'rows');
  const [key, genuine] = [...table.entries()][0] as [string, { seq: number }];
  table.set(key, { ...genuine, seq: 50 });
  expect(await cache.load('d1')).toEqual([]);
});

test('a refused write rejects (the store treats the cache as best effort) and wipe removes only that daemon', async () => {
  const { idb, cache } = rig();
  await cache.commit('d1', [row('a:1', 1)], []);
  await cache.commit('d2', [row('a:1', 1)], []);
  idb.failNextCommit();
  await expect(cache.commit('d1', [row('a:2', 2)], [])).rejects.toThrow('quota');
  expect(idb.rows('fy-sync', 'rows').size).toBe(2);
  await cache.wipe('d1');
  expect(idb.rows('fy-sync', 'rows').size).toBe(1);
  expect((await cache.load('d2')).map(held => held.id)).toEqual(['a:1']);
});

test('the first shape of the database (rows in the clear) is dropped when the new one opens', async () => {
  const idb = fakeIdb();
  const old = idb.factory.open('fy-sync', 1);
  old.onupgradeneeded = () => {
    old.result.createObjectStore('objects', { keyPath: 'key' });
  };
  await new Promise(resolve => {
    old.onsuccess = () => resolve(undefined);
  });
  const backing = new MemoryHeldBacking();
  const stores = new HeldStores(backing, () => 1);
  const cache = new IndexedDbSyncCache(idb.factory, daemon => stores.for(daemon));
  await cache.commit('d1', [row('a:1', 1)], []);
  expect(idb.rows('fy-sync', 'objects').size).toBe(0);
  expect((await cache.load('d1')).map(held => held.id)).toEqual(['a:1']);
});

test('a key a page replaced with one of its own wipes the daemon: its rows are a miss, and the next save starts afresh', async () => {
  const { cache, backing, stores, idb } = rig();
  await cache.commit('d1', [row('a:1', 1)], []);
  const own = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  backing.forgeKey('d1', own);
  expect(await cache.load('d1')).toEqual([]);
  expect(stores.for('d1').generation).toBeGreaterThan(0);
  expect(idb.rows('fy-sync', 'rows').size).toBe(0);
  await cache.commit('d1', [row('a:2', 2)], []);
  expect((await cache.load('d1')).map(held => held.id)).toEqual(['a:2']);
});

test('supersedes: the same or a later version, or an explicit rollback; never an older one by number alone', () => {
  const at = (epoch: number, seq: number) => ({ epoch, seq });
  expect(supersedes({ version: at(1, 1) }, undefined)).toBe(true);
  expect(supersedes({ version: at(1, 2) }, at(1, 2))).toBe(true);
  expect(supersedes({ version: at(1, 3) }, at(1, 2))).toBe(true);
  expect(supersedes({ version: at(2, 0) }, at(1, 9))).toBe(true);
  expect(supersedes({ version: at(1, 1) }, at(1, 2))).toBe(false);
  expect(supersedes({ version: at(1, 9) }, at(2, 0))).toBe(false);
  expect(supersedes({ version: at(1, 1), rollbackFrom: at(1, 2) }, at(1, 2))).toBe(true);
  expect(supersedes({ version: at(1, 1), rollbackFrom: at(1, 2) }, at(1, 3))).toBe(false);
});

test('evictedRows: least recently used first, never a kept one, and only as many as the bounds need', () => {
  const metas = Array.from({ length: MAX_HELD_ROWS + 3 }, (_, n) => ({ key: `k${n}`, bytes: 10, usedAt: n }));
  expect(evictedRows(metas, new Set(['k0']))).toEqual(['k1', 'k2', 'k3']);
  expect(evictedRows(metas.slice(0, 5), new Set())).toEqual([]);
  const fat = [
    { key: 'a', bytes: MAX_HELD_BYTES, usedAt: 1 },
    { key: 'b', bytes: 1, usedAt: 2 },
  ];
  expect(evictedRows(fat, new Set())).toEqual(['a']);
  expect(evictedRows(fat, new Set(['a', 'b']))).toEqual([]);
});

test('a row whose seal opens to something that is not a row, or to another id, is a miss', async () => {
  const { idb, cache, stores } = rig();
  await cache.commit('d1', [row('a:1', 1)], []);
  const table = idb.rows('fy-sync', 'rows');
  const [genuine] = [...table.values()] as Record<string, unknown>[];
  const vault = stores.for('d1');
  const key = String((genuine as { key: string }).key);
  for (const text of [
    'not json',
    JSON.stringify({ nothing: true }),
    JSON.stringify({ id: 'a:other', epoch: 1, seq: 1, asOf: 1, more: false, gaps: [] }),
  ]) {
    const sealed = await vault.seal(key, text);
    table.set(key, { ...(genuine as object), iv: sealed?.iv, data: sealed?.data });
    expect(await cache.load('d1')).toEqual([]);
  }
});
