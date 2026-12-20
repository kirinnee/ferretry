import { expect, test } from 'bun:test';
import { type HeldObject, MemorySyncCache } from '../../../src/sync/cache.ts';
import { FLUSH_AFTER_MS, MAX_FOLLOWED } from '../../../src/sync/limits.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

async function rig(held: readonly HeldObject[] = [], cache = new MemorySyncCache()) {
  if (held.length > 0) await cache.commit('d1', held, []);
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
  });
  const heard: string[] = [];
  store.subscribe(() => heard.push(store.connection()));
  return { store, transport, timers, wake, cache, clock, heard };
}
const v = (seq: number, epoch = 1) => ({ epoch, seq });
const sent = (link: { sent: string[] }) => link.sent.map(text => JSON.parse(text));

test('a cached copy is on screen before the daemon says a word, and is stale until the link says otherwise', async () => {
  const { store, transport } = await rig([
    { id: 'ferret:a', version: v(4), value: { n: 4 }, asOf: 500, more: false, gaps: [], usedAt: 500 },
  ]);
  await store.start();
  expect(store.get('ferret:a')).toMatchObject({ status: 'stale', value: { n: 4 }, asOf: 500, version: v(4) });
  expect(store.connection()).toBe('connecting');
  const release = store.follow('ferret:a');
  transport.last.open();
  expect(sent(transport.last)).toEqual([{ t: 'sync-subscribe', objects: [{ id: 'ferret:a', from: v(4) }] }]);
  transport.last.frame({ t: 'sync-idle', object: 'ferret:a', version: v(4) });
  expect(store.get('ferret:a')).toMatchObject({ status: 'live', asOf: 1000 });
  release();
});

test('resume by version: what is held is asked from; a new object is asked from none and a reset fills it', async () => {
  const { store, transport } = await rig();
  await store.start();
  store.follow('ferret:a');
  expect(store.get('ferret:a')?.status).toBe('loading');
  transport.last.open();
  expect(sent(transport.last)[0].objects).toEqual([{ id: 'ferret:a', from: 'none' }]);
  transport.last.frame({ t: 'sync-reset', object: 'ferret:a', version: v(3), snapshot: { rows: [1] }, more: true });
  expect(store.get('ferret:a')).toMatchObject({ status: 'live', value: { rows: [1] }, version: v(3), more: true });
  transport.last.frame({
    t: 'sync-change',
    object: 'ferret:a',
    version: v(4),
    change: { op: 'patch', patch: [{ op: 'add', path: '/rows/-', value: 2 }] },
  });
  expect(store.get('ferret:a')?.value).toEqual({ rows: [1, 2] });
  transport.last.drop('lost');
  expect(store.get('ferret:a')?.status).toBe('stale');
  expect(store.connection()).toBe('offline');
  const { timers } = { timers: (store as unknown as { deps: { timers: ManualTimers } }).deps.timers };
  timers.advance(1000);
  transport.last.open();
  expect(sent(transport.last)[0].objects).toEqual([{ id: 'ferret:a', from: v(4) }]);
});

test('a change at or under the held version is dropped; a skipped version (stale text) is taken', async () => {
  const { store, transport } = await rig();
  await store.start();
  store.follow('status:a');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'status:a', version: v(1), snapshot: 'a', more: false });
  transport.last.frame({ t: 'sync-change', object: 'status:a', version: v(1), change: { op: 'text', text: 'dup' } });
  expect(store.get('status:a')?.value).toBe('a');
  transport.last.frame({ t: 'sync-change', object: 'status:a', version: v(9), change: { op: 'text', text: 'newest' } });
  expect(store.get('status:a')).toMatchObject({ value: 'newest', version: v(9) });
  transport.last.frame({
    t: 'sync-change',
    object: 'status:a',
    version: v(10),
    change: { op: 'gap', reason: 'reconnect' },
  });
  expect(store.get('status:a')?.gaps).toEqual(['reconnect']);
});

test('a change the copy cannot take, another epoch, or one with nothing held asks again from none', async () => {
  const { store, transport } = await rig();
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'doc:a', version: v(1), snapshot: { a: 1 }, more: false });
  transport.last.frame({ t: 'sync-change', object: 'doc:a', version: v(2), change: { op: 'append', items: [1] } });
  expect(sent(transport.last).at(-1)).toEqual({ t: 'sync-subscribe', objects: [{ id: 'doc:a', from: 'none' }] });
  expect(store.get('doc:a')).toMatchObject({ status: 'stale', version: undefined, value: { a: 1 } });
  transport.last.frame({ t: 'sync-change', object: 'doc:a', version: v(3), change: { op: 'text', text: 'x' } });
  expect(sent(transport.last)).toHaveLength(3);
  transport.last.frame({ t: 'sync-reset', object: 'doc:a', version: v(5), snapshot: {}, more: false });
  transport.last.frame({ t: 'sync-change', object: 'doc:a', version: v(6, 2), change: { op: 'text', text: 'x' } });
  expect(sent(transport.last)).toHaveLength(4);
  transport.last.frame({ t: 'sync-idle', object: 'doc:a', version: v(99) });
  expect(sent(transport.last)).toHaveLength(5);
});

test('gone ends the object, drops its row, and following it again asks again', async () => {
  const { store, transport, timers, cache } = await rig([
    { id: 'ferret:a', version: v(1), value: 1, asOf: 1, more: false, gaps: [], usedAt: 1 },
  ]);
  await store.start();
  store.follow('ferret:a');
  transport.last.open();
  transport.last.frame({ t: 'sync-gone', object: 'ferret:a' });
  expect(store.get('ferret:a')).toMatchObject({ status: 'gone', value: undefined, version: undefined });
  timers.advance(FLUSH_AFTER_MS);
  await store.flush();
  expect(await cache.load('d1')).toEqual([]);
  store.follow('ferret:a');
  expect(store.get('ferret:a')?.status).toBe('loading');
  expect(sent(transport.last).at(-1)).toEqual({ t: 'sync-subscribe', objects: [{ id: 'ferret:a', from: 'none' }] });
});

test('a gone object that is followed again starts as loading and asks for itself as new', async () => {
  const { store, transport } = await rig();
  await store.start();
  const release = store.follow('a:b');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:b', version: v(1), snapshot: 1, more: false });
  transport.last.frame({ t: 'sync-gone', object: 'a:b' });
  release();
  store.follow('a:b');
  expect(store.get('a:b')?.status).toBe('loading');
});

test('the cache holds the value and its version together: ONE transaction for a burst, after the flush delay', async () => {
  const commits: { rows: readonly HeldObject[]; drop: readonly string[] }[] = [];
  const cache = new MemorySyncCache();
  const commit = cache.commit.bind(cache);
  cache.commit = async (daemon, rows, drop) => {
    commits.push({ rows, drop });
    return commit(daemon, rows, drop);
  };
  const { store, transport, timers } = await rig([], cache);
  await store.start();
  store.follow('a:1');
  store.follow('a:2');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 'one', more: false });
  transport.last.frame({ t: 'sync-reset', object: 'a:2', version: v(7), snapshot: 'two', more: false });
  transport.last.frame({ t: 'sync-change', object: 'a:1', version: v(2), change: { op: 'text', text: 'one!' } });
  timers.advance(FLUSH_AFTER_MS - 1);
  expect(commits).toHaveLength(0);
  timers.advance(1);
  await store.flush();
  expect(commits).toHaveLength(1);
  expect(commits[0]!.rows.map(row => [row.id, row.version.seq, row.value])).toEqual([
    ['a:1', 2, 'one!'],
    ['a:2', 7, 'two'],
  ]);
  await store.flush();
  expect(commits).toHaveLength(1);
});

test('a cache that cannot be read or written is an empty one: memory is the truth and nothing throws', async () => {
  const cache = new MemorySyncCache();
  cache.load = async () => {
    throw new Error('no storage');
  };
  cache.commit = async () => {
    throw new Error('quota');
  };
  const { store, transport } = await rig([], cache);
  await store.start();
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 'x', more: false });
  await store.flush();
  expect(store.get('a:1')?.value).toBe('x');
});

test('unfollow keeps the copy but stops the stream; the last release unsubscribes, an early double release is harmless', async () => {
  const { store, transport } = await rig();
  await store.start();
  const first = store.follow('a:1');
  const second = store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 'x', more: false });
  first();
  first();
  expect(sent(transport.last)).toHaveLength(1);
  second();
  expect(sent(transport.last).at(-1)).toEqual({ t: 'sync-unsubscribe', objects: ['a:1'] });
  expect(store.get('a:1')).toMatchObject({ status: 'stale', value: 'x' });
  transport.last.frame({ t: 'sync-change', object: 'a:1', version: v(2), change: { op: 'text', text: 'ignored' } });
  transport.last.frame({
    t: 'sync-change',
    object: 'nobody:1',
    version: v(2),
    change: { op: 'text', text: 'ignored' },
  });
  expect(store.get('a:1')?.value).toBe('x');
  expect(store.get('nobody:1')).toBeUndefined();
});

test('a device follows no more than the daemon will serve', async () => {
  const { store } = await rig();
  await store.start();
  for (let n = 0; n < MAX_FOLLOWED; n += 1) store.follow(`a:${n}`);
  expect(() => store.follow('a:over')).toThrow(RangeError);
  const release = store.follow('a:3');
  release();
  const held = store.follow('a:0');
  held();
  expect(store.get('a:over')).toBeUndefined();
});

test('re-following a copy that is held but no longer followed counts against the limit', async () => {
  const { store } = await rig([{ id: 'a:kept', version: v(1), value: 1, asOf: 1, more: false, gaps: [], usedAt: 1 }]);
  await store.start();
  for (let n = 0; n < MAX_FOLLOWED; n += 1) store.follow(`a:${n}`);
  expect(() => store.follow('a:kept')).toThrow(RangeError);
});

test('a frame the store cannot read loses the link: copies stay as stale, the redial waits, and pending echoes become unknown', async () => {
  const { store, transport, timers } = await rig();
  await store.start();
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 'x', more: false });
  store.echo.begin('r1', 'send', 'a:1', 'hi');
  transport.last.frame('garbage');
  expect(store.connection()).toBe('offline');
  expect(store.get('a:1')).toMatchObject({ status: 'stale', value: 'x' });
  expect(store.echo.entries()[0]?.state).toBe('unknown');
  expect(transport.links).toHaveLength(1);
  timers.advance(999);
  expect(transport.links).toHaveLength(1);
  timers.advance(1);
  expect(transport.links).toHaveLength(2);
});

test('a daemon that keeps sending what cannot be read is waited on longer each time, and a good frame ends the wait', async () => {
  const { store, transport, timers } = await rig();
  await store.start();
  store.follow('a:1');
  const redials: number[] = [];
  for (const waited of [1000, 2000, 4000]) {
    transport.last.open();
    transport.last.frame('garbage');
    const before = transport.links.length;
    timers.advance(waited - 1);
    expect(transport.links).toHaveLength(before);
    timers.advance(1);
    redials.push(transport.links.length);
  }
  expect(redials).toEqual([2, 3, 4]);
  transport.last.open();
  transport.last.frame({ t: 'sync-idle', object: 'a:1', version: v(1) });
  transport.last.frame('garbage');
  timers.advance(1000);
  expect(transport.links).toHaveLength(5);
});

test('connection: connecting, live on open, offline on a drop; a wake with something followed probes the link', async () => {
  const { store, transport, wake, timers, heard } = await rig();
  await store.start();
  store.follow('a:1');
  transport.last.open();
  expect(store.connection()).toBe('live');
  wake.fire();
  expect(sent(transport.last)).toHaveLength(2);
  timers.advance(5000);
  expect(store.connection()).toBe('offline');
  expect(heard).toContain('live');
  store.retry();
});

test('stop writes what is pending and leaves; start twice is once; forget wipes the machine', async () => {
  const { store, transport, cache } = await rig();
  await store.start();
  await store.start();
  expect(transport.links).toHaveLength(1);
  store.follow('a:1');
  transport.last.open();
  transport.last.frame({ t: 'sync-reset', object: 'a:1', version: v(1), snapshot: 'x', more: false });
  await store.stop();
  await store.stop();
  expect(transport.links[0]!.closed).toHaveLength(1);
  expect((await cache.load('d1')).map(row => row.id)).toEqual(['a:1']);
  await store.forget();
  expect(await cache.load('d1')).toEqual([]);
  expect(store.get('a:1')).toBeUndefined();
});

test('a stop that lands while the cache is still loading dials nothing', async () => {
  const cache = new MemorySyncCache();
  let release: () => void = () => undefined;
  cache.load = () => new Promise(resolve => (release = () => resolve([])));
  const { store, transport } = await rig([], cache);
  const starting = store.start();
  await store.stop();
  release();
  await starting;
  expect(transport.links).toHaveLength(0);
});

test('link says why the link is not live, and dropLink loses an open one on the backoff', async () => {
  const { store, transport, timers } = await rig();
  await store.start();
  store.follow('a:1');
  expect(store.link()).toBe('connecting');
  transport.last.open();
  expect(store.link()).toBe('open');
  store.dropLink('the document was not one this page can read');
  expect(store.link()).toBe('waiting');
  expect(store.connection()).toBe('offline');
  timers.advance(1000);
  expect(transport.links).toHaveLength(2);
  transport.last.drop('refused', undefined, { status: 404, body: {} });
  expect(store.link()).toBe('refused');
});
