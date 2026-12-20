/**
 * Device Sync, round 1 of the review: what the cache keeps at rest (sealed), what it refuses to regress, what a reload
 * draws as complete, how an echo ends, what a locked machine does to the link, and every bound. Each test names the
 * review finding it closes.
 */
import { expect, test } from 'bun:test';
import { HeldStores } from '../../../src/storage/held-store.ts';
import { type HeldObject, IndexedDbSyncCache, MemorySyncCache, type SyncCache } from '../../../src/sync/cache.ts';
import { EchoLedger } from '../../../src/sync/echo.ts';
import { FLUSH_AFTER_MS, MAX_HELD_ROWS } from '../../../src/sync/limits.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';
import { fakeIdb } from './fake-idb.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

const v = (seq: number, epoch = 1) => ({ epoch, seq });
const held = (id: string, seq: number, extra: Partial<HeldObject> = {}): HeldObject => ({
  id,
  version: v(seq),
  value: { seq },
  asOf: seq,
  more: false,
  gaps: [],
  usedAt: seq,
  ...extra,
});
const sent = (link: { sent: string[] }) => link.sent.map(text => JSON.parse(text));

function sealedCache() {
  const idb = fakeIdb();
  const backing = new MemoryHeldBacking();
  const stores = new HeldStores(backing, () => 1000);
  const cache = new IndexedDbSyncCache(idb.factory, daemon => stores.for(daemon));
  return { idb, backing, stores, cache };
}

async function rig(
  options: {
    cache?: SyncCache;
    kinds?: ConstructorParameters<typeof SyncStore>[0]['kinds'];
    needsUnlock?: ConstructorParameters<typeof SyncStore>[0]['needsUnlock'];
    wiped?: ConstructorParameters<typeof SyncStore>[0]['wiped'];
  } = {},
) {
  const cache = options.cache ?? new MemorySyncCache();
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const wake = new ManualWake();
  const clock = { at: 1000 };
  const store = new SyncStore({
    daemonId: 'd1',
    transport,
    cache,
    timers,
    wake,
    now: () => clock.at,
    random: () => 1,
    ...(options.kinds === undefined ? {} : { kinds: options.kinds }),
    ...(options.needsUnlock === undefined ? {} : { needsUnlock: options.needsUnlock }),
    ...(options.wiped === undefined ? {} : { wiped: options.wiped }),
  });
  return { store, transport, timers, wake, cache, clock };
}

// ─── a. clear text at rest ──────────────────────────────────────────────────────────────────────────────────────────

test('a: a persisted row is sealed: its value, its id and its gaps are nowhere in the raw database', async () => {
  const { idb, cache } = sealedCache();
  await cache.commit('d1', [held('ferret:needle-id', 3, { value: { text: 'needle-text' }, gaps: ['needle-gap'] })], []);
  const raw = idb.raw();
  for (const secret of ['needle-text', 'needle-id', 'needle-gap']) expect(raw).not.toContain(secret);
  const [back] = await cache.load('d1');
  expect(back).toMatchObject({ id: 'ferret:needle-id', value: { text: 'needle-text' }, gaps: ['needle-gap'] });
});

test('a: a row that was written without the key, or moved under another name, does not open: it is a miss', async () => {
  const { idb, cache } = sealedCache();
  await cache.commit('d1', [held('a:1', 1), held('a:2', 2)], []);
  const table = idb.rows('fy-sync', 'rows');
  const [first, second] = [...table.values()] as Record<string, unknown>[];
  expect(first).toBeDefined();
  // a clear row another page wrote, and a real row copied onto another row's name
  table.set('forged', {
    key: 'forged',
    daemonId: 'd1',
    epoch: 1,
    seq: 9,
    bytes: 1,
    usedAt: 1,
    value: { clear: 'text' },
  });
  table.set(String((first as { key: string }).key), { ...(second as object), key: (first as { key: string }).key });
  const ids = (await cache.load('d1')).map(row => row.id);
  expect(ids).not.toContain('forged');
  expect(ids).toHaveLength(1);
});

test('a: a wipe of the held store wipes the sync rows too, and a commit in flight across it never lands', async () => {
  const { idb, cache, stores } = sealedCache();
  await cache.commit('d1', [held('a:1', 1)], []);
  const landing = cache.commit('d1', [held('a:2', 2)], []);
  await stores.for('d1').wipe();
  await landing.catch(() => undefined);
  expect(idb.rows('fy-sync', 'rows').size).toBe(0);
  expect(await cache.load('d1')).toEqual([]);
});

test('a: a load in flight across a wipe is dropped', async () => {
  const { cache, stores } = sealedCache();
  await cache.commit('d1', [held('a:1', 1)], []);
  const loading = cache.load('d1');
  await stores.for('d1').wipe();
  expect(await loading).toEqual([]);
});

test('a: the store forgets its values and echo bodies the moment the held store is wiped, and asks the daemon afresh', async () => {
  const { stores, cache } = sealedCache();
  let wipe: (() => void) | undefined;
  const { store, transport } = await rig({
    cache,
    wiped: listener => {
      wipe = listener;
      return stores.for('d1').onWipe(listener);
    },
  });
  await store.start();
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 'secret-value', more: false });
  store.echo.begin('r1', 'send', 'a:1', 'secret-body');
  await stores.for('d1').wipe();
  expect(wipe).toBeDefined();
  expect(JSON.stringify(store.get('a:1'))).not.toContain('secret-value');
  expect(store.get('a:1')).toMatchObject({ status: 'loading', value: undefined, version: undefined });
  expect(JSON.stringify(store.echo.entries())).not.toContain('secret-body');
  transport.last.open();
  expect(sent(transport.last).at(-1)).toEqual({ t: 'sync-subscribe', objects: [{ id: 'a:1', from: 'none' }] });
});

// ─── b. version regress ─────────────────────────────────────────────────────────────────────────────────────────────

test('b: two tabs: seq 2 then a delayed seq 1 leaves seq 2, in either cache', async () => {
  for (const cache of [new MemorySyncCache(), sealedCache().cache]) {
    await cache.commit('d1', [held('a:1', 2)], []);
    await cache.commit('d1', [held('a:1', 1)], []);
    expect((await cache.load('d1')).map(row => row.version.seq)).toEqual([2]);
  }
});

test('b: a later epoch replaces an older one; an older epoch never does; the same version only refreshes', async () => {
  const cache = new MemorySyncCache();
  await cache.commit('d1', [held('a:1', 5)], []);
  await cache.commit('d1', [{ ...held('a:1', 0), version: v(0, 2), value: 'rebuilt' }], []);
  expect((await cache.load('d1'))[0]).toMatchObject({ version: v(0, 2), value: 'rebuilt' });
  await cache.commit('d1', [{ ...held('a:1', 9), version: v(9, 1) }], []);
  expect((await cache.load('d1'))[0]?.version).toEqual(v(0, 2));
  await cache.commit('d1', [{ ...held('a:1', 0), version: v(0, 2), value: 'again', asOf: 99 }], []);
  expect((await cache.load('d1'))[0]).toMatchObject({ value: 'again', asOf: 99 });
});

test('b: a rollback the server made explicit is written; a smaller number alone is not enough', async () => {
  const cache = new MemorySyncCache();
  await cache.commit('d1', [held('a:1', 7)], []);
  await cache.commit('d1', [held('a:1', 3)], []);
  expect((await cache.load('d1'))[0]?.version.seq).toBe(7);
  await cache.commit('d1', [{ ...held('a:1', 3), reset: true }], []);
  expect(await cache.load('d1')).toEqual([]);
  await cache.commit('d1', [held('a:1', 3)], []);
  expect((await cache.load('d1'))[0]?.version.seq).toBe(3);
});

test('b: a reset the daemon sends in answer to the version held (it is ahead of the head) is that explicit rollback', async () => {
  const cache = new MemorySyncCache();
  await cache.commit('d1', [held('a:1', 7)], []);
  const { store, transport, timers } = await rig({ cache });
  await store.start();
  store.follow('a:1');
  transport.last.open();
  expect(sent(transport.last)[0].objects).toEqual([{ id: 'a:1', from: v(7) }]);
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(2), snapshot: 'rolled back', more: false });
  expect(store.get('a:1')).toMatchObject({ value: 'rolled back', version: v(2) });
  timers.advance(FLUSH_AFTER_MS);
  await store.flush();
  expect(await cache.load('d1')).toEqual([]);
  transport.last.frame({ t: 'sync-idle', object: 'a:1', version: v(2) });
  await store.flush();
  expect((await cache.load('d1'))[0]).toMatchObject({ value: 'rolled back', version: v(2) });
});

test('b: a delayed older reset (asked from nothing) never replaces a newer held view, in memory or in the cache', async () => {
  const cache = new MemorySyncCache();
  const { store, transport, timers } = await rig({ cache });
  await store.start();
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(2), snapshot: 'two', more: false });
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 'one', more: false });
  expect(store.get('a:1')).toMatchObject({ value: 'two', version: v(2) });
  timers.advance(FLUSH_AFTER_MS);
  await store.flush();
  expect((await cache.load('d1'))[0]?.version).toEqual(v(2));
});

// ─── c. partial pages ───────────────────────────────────────────────────────────────────────────────────────────────

test('c: a partial page and its gaps are stored with the value and version, and a reload draws them as they were', async () => {
  const cache = new MemorySyncCache();
  const first = await rig({ cache });
  await first.store.start();
  first.store.follow('a:1');
  first.transport.last.open();
  first.transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: { rows: [1] }, more: true });
  first.transport.last.frame({
    t: 'sync-change',
    object: 'a:1',
    version: v(2),
    change: { op: 'gap', reason: 'reconnect' },
  });
  first.timers.advance(FLUSH_AFTER_MS);
  await first.store.flush();
  const second = await rig({ cache });
  await second.store.start();
  expect(second.store.get('a:1')).toMatchObject({ status: 'stale', more: true, gaps: ['reconnect'], version: v(2) });
});

test('c: the sealed cache keeps completeness and gaps in the same row as the value', async () => {
  const { cache } = sealedCache();
  await cache.commit('d1', [held('a:1', 1, { more: true, gaps: ['too-large'] })], []);
  expect((await cache.load('d1'))[0]).toMatchObject({ more: true, gaps: ['too-large'] });
});

// ─── d. echo and the server row ─────────────────────────────────────────────────────────────────────────────────────

const chat = { requestIds: (row: unknown) => [(row as { request?: string }).request ?? ''].filter(Boolean) };

test('d: the server row that shows an act and the removal of its echo are one update, never both on screen', async () => {
  const { store, transport } = await rig({ kinds: { ferret: chat } });
  await store.start();
  store.follow('ferret:a');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'ferret:a', version: v(1), snapshot: [], more: false });
  store.echo.begin('req-1', 'send', 'ferret:a', 'hello');
  const seen: { rows: number; echoes: number }[] = [];
  const look = () =>
    seen.push({
      rows: ((store.get('ferret:a')?.value ?? []) as unknown[]).length,
      echoes: store.echo.forTarget('ferret:a').length,
    });
  store.subscribe(look);
  store.echo.subscribe(look);
  transport.last.frame({
    t: 'sync-change',
    object: 'ferret:a',
    version: v(2),
    change: { op: 'append', items: [{ request: 'req-1', text: 'hello' }] },
  });
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.some(state => state.rows === 1 && state.echoes === 1)).toBe(false);
  expect(seen.at(-1)).toEqual({ rows: 1, echoes: 0 });
});

test('d: a reset or a patch that shows the request settles its echo too; an object of an unlisted kind settles nothing', async () => {
  const { store, transport } = await rig({ kinds: { ferret: chat } });
  await store.start();
  store.follow('ferret:a');
  store.follow('other:a');
  transport.last.open();
  store.echo.begin('req-1', 'send', 'ferret:a', 'x');
  store.echo.begin('req-2', 'send', 'ferret:a', 'y');
  store.echo.begin('req-3', 'send', 'other:a', 'z');
  transport.last.frame({
    t: 'sync-reset',
    object: 'ferret:a',
    version: v(1),
    snapshot: { request: 'req-1' },
    more: false,
  });
  transport.last.frame({
    t: 'sync-change',
    object: 'ferret:a',
    version: v(2),
    change: { op: 'patch', patch: [{ op: 'replace', path: '/request', value: 'req-2' }] },
  });
  transport.last.frame({
    t: 'sync-reset',
    object: 'other:a',
    version: v(1),
    snapshot: { request: 'req-3' },
    more: false,
  });
  expect(store.echo.entries().map(entry => entry.requestId)).toEqual(['req-3']);
});

// ─── e. unlock_required ─────────────────────────────────────────────────────────────────────────────────────────────

test('e: a stream refused for want of an unlock is not redialled on a timer: a wake or a retry tries again', async () => {
  const { store, transport, timers, wake } = await rig({
    needsUnlock: refusal => refusal.status === 401 && (refusal.body as { code?: string }).code === 'unlock_required',
  });
  await store.start();
  store.follow('a:1');
  transport.last.drop('locked', undefined, { status: 401, body: { code: 'unlock_required' } });
  expect(transport.links).toHaveLength(1);
  expect(timers.pending).toBe(0);
  timers.advance(10 * 60_000);
  expect(transport.links).toHaveLength(1);
  wake.fire();
  expect(transport.links).toHaveLength(2);
  transport.last.drop('locked', undefined, { status: 401, body: { code: 'unlock_required' } });
  timers.advance(10 * 60_000);
  expect(transport.links).toHaveLength(2);
  store.retry();
  expect(transport.links).toHaveLength(3);
});

test('e: any other refusal, or a drop with none, keeps its old retry', async () => {
  const { store, transport, timers } = await rig({ needsUnlock: () => false });
  await store.start();
  store.follow('a:1');
  transport.last.drop('nope', undefined, { status: 401, body: { code: 'other' } });
  expect(timers.pending).toBe(1);
  timers.advance(15_000);
  expect(transport.links).toHaveLength(2);
});

// ─── f. bounds ──────────────────────────────────────────────────────────────────────────────────────────────────────

test('f: 200 held rows with two followed: the cache keeps a bounded number, least recently used out first, never a followed one', async () => {
  const { cache, idb } = sealedCache();
  const rows = Array.from({ length: 200 }, (_, n) => held(`a:${n}`, 1, { usedAt: n }));
  await cache.commit('d1', rows, [], new Set(['a:0', 'a:1']));
  const kept = (await cache.load('d1')).map(row => row.id);
  expect(kept.length).toBeLessThanOrEqual(MAX_HELD_ROWS);
  expect(kept).toContain('a:0');
  expect(kept).toContain('a:1');
  expect(kept).toContain('a:199');
  expect(kept).not.toContain('a:2');
  expect(idb.rows('fy-sync', 'rows').size).toBe(kept.length);
});

test('f: the memory cache obeys the same bounds', async () => {
  const cache = new MemorySyncCache();
  const rows = Array.from({ length: 200 }, (_, n) => held(`a:${n}`, 1, { usedAt: n }));
  await cache.commit('d1', rows, [], new Set(['a:0']));
  const kept = (await cache.load('d1')).map(row => row.id);
  expect(kept.length).toBeLessThanOrEqual(MAX_HELD_ROWS);
  expect(kept).toContain('a:0');
});

test('f: a row too large to hold is not persisted, and an older copy of it goes', async () => {
  const { cache } = sealedCache();
  await cache.commit('d1', [held('a:1', 1)], []);
  await cache.commit('d1', [held('a:1', 2, { value: 'x'.repeat(300_000) })], []);
  expect(await cache.load('d1')).toEqual([]);
});

test('f: a list that grows past its bound is asked for again as a fresh page instead of kept growing', async () => {
  const { store, transport } = await rig();
  await store.start();
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: [], more: false });
  let seq = 1;
  while (sent(transport.last).length < 2 && seq < 5000) {
    seq += 1;
    transport.last.frame({
      t: 'sync-change',
      object: 'a:1',
      version: v(seq),
      change: { op: 'append', items: [seq] },
    });
  }
  expect((store.get('a:1')?.value as unknown[] | undefined)?.length ?? 0).toBeLessThanOrEqual(1000);
  expect(sent(transport.last).at(-1)).toEqual({ t: 'sync-subscribe', objects: [{ id: 'a:1', from: 'none' }] });
});

test('f: the gap history keeps the newest few', async () => {
  const { store, transport } = await rig();
  await store.start();
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 1, more: false });
  for (let seq = 2; seq < 60; seq += 1)
    transport.last.frame({
      t: 'sync-change',
      object: 'a:1',
      version: v(seq),
      change: { op: 'gap', reason: 'reconnect' },
    });
  expect(store.get('a:1')?.gaps.length).toBeLessThanOrEqual(16);
  expect(store.get('a:1')?.gaps.length).toBeGreaterThan(0);
});

test('f: the echo ledger is bounded: settled entries go first, then the oldest, and a huge body is not kept', () => {
  const echo = new EchoLedger(() => 1);
  for (let n = 0; n < 200; n += 1) echo.begin(`r${n}`, 'send', 't');
  expect(echo.entries().length).toBeLessThanOrEqual(64);
  expect(echo.entries().at(-1)?.requestId).toBe('r199');
  const big = echo.begin('big', 'send', 't', 'x'.repeat(100_000));
  expect(big.body).toBeUndefined();
});

test('f: a burst of changes is ONE commit in flight and at most one more waiting, and a purge cancels what waits', async () => {
  const cache = new MemorySyncCache();
  const commits: number[] = [];
  const commit = cache.commit.bind(cache);
  let release: () => void = () => undefined;
  cache.commit = async (daemon, rows, drop, keep) => {
    commits.push(rows.length);
    await new Promise<void>(resolve => (release = resolve));
    return commit(daemon, rows, drop, keep);
  };
  const { store, transport, stores } = await (async () => {
    const backing = new MemoryHeldBacking();
    const heldStores = new HeldStores(backing, () => 1);
    return { ...(await rig({ cache, wiped: listener => heldStores.for('d1').onWipe(listener) })), stores: heldStores };
  })();
  await store.start();
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 0, more: false });
  const first = store.flush();
  await Promise.resolve();
  for (let seq = 2; seq < 30; seq += 1) {
    transport.last.frame({ t: 'sync-change', object: 'a:1', version: v(seq), change: { op: 'text', text: `${seq}` } });
    void store.flush();
  }
  expect(commits).toEqual([1]);
  await stores.for('d1').wipe();
  release();
  await first;
  await store.flush();
  // the commit that was waiting behind the first one never ran: it was queued before the purge
  expect(commits).toEqual([1]);
  expect(await cache.load('d1')).toEqual([]);
});

test('f: idle copies in memory are bounded, least recently used out first, and a followed one is never evicted', async () => {
  const { store, transport } = await rig();
  await store.start();
  store.follow('keep:1');
  transport.last.open();
  for (let n = 0; n < 150; n += 1) {
    const release = store.follow(`idle:${n}`);
    transport.last.frame({ t: 'sync-reset', object: `idle:${n}`, version: v(1), snapshot: n, more: false });
    release();
  }
  const idle = [...Array(150).keys()].filter(n => store.get(`idle:${n}`) !== undefined);
  expect(idle.length).toBeLessThanOrEqual(64);
  expect(idle).toContain(149);
  expect(idle).not.toContain(0);
  expect(store.get('keep:1')).toBeDefined();
});

test('d: a reader that fails settles nothing and costs the frame nothing', async () => {
  const { store, transport } = await rig({
    kinds: {
      ferret: {
        requestIds: () => {
          throw new Error('unreadable row');
        },
      },
    },
  });
  await store.start();
  store.follow('ferret:a');
  transport.last.open();
  store.echo.begin('req-1', 'send', 'ferret:a', 'x');
  transport.last.frame({ t: 'sync-reset', object: 'ferret:a', version: v(1), snapshot: 1, more: false });
  expect(store.get('ferret:a')?.value).toBe(1);
  expect(store.echo.entries()).toHaveLength(1);
});
