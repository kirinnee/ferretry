import { expect, test } from 'bun:test';
import { type HeldObject, MemorySyncCache } from '../../../src/sync/cache.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

function rig(cache = new MemorySyncCache()) {
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const wipes = new Set<() => void>();
  const store = new SyncStore({
    daemonId: 'machine',
    cache,
    transport,
    timers,
    wake: new ManualWake(),
    now: () => 200,
    random: () => 1,
    wiped: listener => {
      wipes.add(listener);
      return () => {
        wipes.delete(listener);
      };
    },
  });
  const wipe = (): void => {
    for (const listener of [...wipes]) listener();
  };
  return { store, transport, timers, wipe, wipes, cache };
}
const reset = (snapshot: string) => ({
  t: 'sync-reset',
  object: 'doc:a',
  version: { epoch: 1, seq: 1 },
  snapshot,
  more: false,
});

test('a stopped store still forgets every held value and echo on a wipe', async () => {
  const { store, transport, wipe, cache } = rig();
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame(reset('former-value'));
  store.echo.begin('r1', 'send', 'doc:a', 'former-body');
  await store.stop();
  wipe();
  expect(store.get('doc:a')).toMatchObject({ status: 'loading', value: undefined, version: undefined, generation: 1 });
  expect(store.echo.entries()).toEqual([]);
  await store.flush();
  expect(await cache.load('machine')).toEqual([]);
});

test('old socket callbacks after a wipe cannot repopulate the new generation', async () => {
  const { store, transport, wipe } = rig();
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  const old = transport.last;
  old.frame(reset('former-value'));
  wipe();
  old.frame(reset('former-value'));
  expect(store.get('doc:a')).toMatchObject({ status: 'loading', value: undefined, generation: 1 });
  expect(transport.links).toHaveLength(2);
  transport.last.open();
  expect(JSON.parse(transport.last.sent[0]!).objects).toEqual([{ id: 'doc:a', from: 'none' }]);
  transport.last.frame(reset('new-value'));
  expect(store.get('doc:a')).toMatchObject({ value: 'new-value', generation: 1 });
  await store.stop();
});

test('a new generation write waits for the old write and its wipe, then survives', async () => {
  const cache = new MemorySyncCache();
  const commit = cache.commit.bind(cache);
  let written!: () => void;
  let first = true;
  cache.commit = async (daemon, rows, drop, keep) => {
    if (first) {
      first = false;
      await new Promise<void>(resolve => {
        written = resolve;
      });
    }
    await commit(daemon, rows, drop, keep);
  };
  const { store, transport, wipe, timers } = rig(cache);
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame(reset('former-value'));
  const oldFlush = store.flush();
  await Promise.resolve();
  wipe();
  transport.last.open();
  transport.last.frame(reset('new-value'));
  written();
  await oldFlush;
  timers.advance(250);
  await store.flush();
  expect((await cache.load('machine'))[0]?.value).toBe('new-value');
  await store.stop();
  expect(timers.pending).toBe(0);
});

test('forget invalidates pending loads and releases its wipe subscription', async () => {
  const cache = new MemorySyncCache();
  let loaded!: (rows: readonly HeldObject[]) => void;
  cache.load = () =>
    new Promise(resolve => {
      loaded = resolve;
    });
  const { store, transport, wipes, timers } = rig(cache);
  const starting = store.start();
  store.follow('doc:a');
  await store.forget();
  loaded([{ id: 'doc:a', version: { epoch: 1, seq: 1 }, value: 'former', asOf: 1, usedAt: 1, more: false, gaps: [] }]);
  await starting;
  expect(store.get('doc:a')).toBeUndefined();
  expect(transport.links).toHaveLength(0);
  expect(wipes.size).toBe(0);
  expect(timers.pending).toBe(0);
});

test('an observer notified while echo text is purged cannot deliver an old socket answer', async () => {
  const { store, transport, wipe } = rig();
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  const old = transport.last;
  old.frame(reset('former-value'));
  store.echo.begin('pending', 'send', 'doc:a', 'former-body');
  let injected = false;
  store.subscribe(() => {
    if (store.get('doc:a')?.generation !== 1 || injected) return;
    injected = true;
    old.frame(reset('former-value'));
  });
  wipe();
  expect(injected).toBe(true);
  expect(store.get('doc:a')).toMatchObject({ value: undefined, version: undefined, generation: 1 });
  await store.stop();
});

test('stop drains the fresh generation waiting behind an old write and leaves no flush timer', async () => {
  const cache = new MemorySyncCache();
  const commit = cache.commit.bind(cache);
  let written!: () => void;
  let first = true;
  cache.commit = async (daemon, rows, drop, keep) => {
    if (first) {
      first = false;
      await new Promise<void>(resolve => {
        written = resolve;
      });
    }
    await commit(daemon, rows, drop, keep);
  };
  const { store, transport, wipe, timers } = rig(cache);
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame(reset('former-value'));
  const oldFlush = store.flush();
  await Promise.resolve();
  wipe();
  transport.last.open();
  transport.last.frame(reset('new-value'));
  const stopping = store.stop();
  written();
  await Promise.all([oldFlush, stopping]);
  expect((await cache.load('machine'))[0]?.value).toBe('new-value');
  expect(timers.pending).toBe(0);
});

test('an ordinary flush finishes its batch while live changes wait for the next flush', async () => {
  const cache = new MemorySyncCache();
  const commit = cache.commit.bind(cache);
  const { store, transport, timers } = rig(cache);
  let commits = 0;
  let streaming = true;
  cache.commit = async (daemon, rows, drop, keep) => {
    commits += 1;
    await commit(daemon, rows, drop, keep);
    // Enough further arrivals to distinguish a bounded flush from draining the live stream until quiet.
    if (streaming && commits < 4)
      transport.last.frame({ ...reset(`value-${commits + 1}`), version: { epoch: 1, seq: commits + 1 } });
  };
  await store.start();
  store.follow('doc:a');
  transport.last.open();
  transport.last.frame(reset('value-1'));
  await store.flush();
  expect(commits).toBe(2);
  expect(timers.pending).toBe(1);
  streaming = false;
  await store.stop();
  expect((await cache.load('machine'))[0]?.value).toBe('value-3');
  expect(timers.pending).toBe(0);
});
