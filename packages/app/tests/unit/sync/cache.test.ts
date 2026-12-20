import { expect, test } from 'bun:test';
import { IndexedDbSyncCache, MemorySyncCache } from '../../../src/sync/cache.ts';
import { fakeIndexedDb } from './support.ts';

const row = (id: string, seq: number) => ({ id, version: { epoch: 1, seq }, value: { seq }, asOf: seq });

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

test('the IndexedDB cache writes the value and its version as one row, per daemon, and reads them back whole', async () => {
  const { factory, rows, opens } = fakeIndexedDb();
  const cache = new IndexedDbSyncCache(factory);
  await cache.commit('d1', [row('a:1', 1), row('a:2', 2)], []);
  await cache.commit('d2', [row('a:1', 9)], []);
  await cache.commit('d1', [row('a:3', 3)], ['a:2']);
  expect(opens()).toBe(1);
  expect(rows.size).toBe(3);
  expect((await cache.load('d1')).map(held => [held.id, held.version.seq, held.value])).toEqual([
    ['a:1', 1, { seq: 1 }],
    ['a:3', 3, { seq: 3 }],
  ]);
});

test('a row another page wrote, in another shape or for another daemon, is a miss and never an error', async () => {
  const { factory, rows } = fakeIndexedDb();
  const cache = new IndexedDbSyncCache(factory);
  await cache.commit('d1', [row('a:1', 1)], []);
  rows.set('forged', { key: 'forged', row: { format: 1, daemonId: 'd1', id: 'x', version: 'not a version', asOf: 1 } });
  rows.set('other-format', {
    key: 'x',
    row: { format: 2, daemonId: 'd1', id: 'x', version: { epoch: 1, seq: 1 }, asOf: 1 },
  });
  rows.set('bare', { key: 'bare' });
  expect((await cache.load('d1')).map(held => held.id)).toEqual(['a:1']);
  expect(await cache.load('d9')).toEqual([]);
});

test('a refused write rejects (the store treats the cache as best effort) and wipe removes only that daemon', async () => {
  const { factory, rows, failNextCommit } = fakeIndexedDb();
  const cache = new IndexedDbSyncCache(factory);
  await cache.commit('d1', [row('a:1', 1)], []);
  await cache.commit('d2', [row('a:1', 1)], []);
  failNextCommit();
  await expect(cache.commit('d1', [row('a:2', 2)], [])).rejects.toThrow('quota');
  expect(rows.size).toBe(2);
  await cache.wipe('d1');
  expect([...rows.keys()].map(key => key.split('\u0000')[0])).toEqual(['d2']);
});
