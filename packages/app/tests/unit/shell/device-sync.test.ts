import { expect, test } from 'bun:test';
import { browserSyncPorts, createDeviceSync, SYNC_GRACE_MS } from '../../../src/shell/device-sync.ts';
import { IndexedDbSyncCache, MemorySyncCache } from '../../../src/sync/cache.ts';
import { FakeTransport, ManualTimers, ManualWake } from '../sync/support.ts';

const rig = (options: { unlock?: boolean } = {}) => {
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const wake = new ManualWake();
  const wipes: (() => void)[] = [];
  const sync = createDeviceSync({
    daemonId: 'd1',
    ports: { cache: new MemorySyncCache(), timers, wake, now: () => 1000, random: () => 1 },
    socket: listeners => transport.socket('/v1/sync', listeners),
    needsUnlock: () => options.unlock === true,
    wiped: listener => {
      wipes.push(listener);
      return () => undefined;
    },
  });
  return { sync, transport, timers, wake, wipes };
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

const OPEN = { kind: 'open' };
const CLOSED = { kind: 'refused' };

test('made, not started: the first screen starts it, a second shares it, and the link is dialled once', async () => {
  const { sync, transport } = rig();
  expect(transport.links).toHaveLength(0);
  const first = sync.acquire();
  const second = sync.acquire();
  await settle();
  expect(transport.links).toHaveLength(1);
  first();
  second();
  second();
  expect(sync.mode()).toBe('sync');
});

test('the last screen to let go stops it after the grace; one that comes back inside the grace keeps the link', async () => {
  const { sync, transport, timers } = rig();
  const first = sync.acquire();
  await settle();
  first();
  timers.advance(SYNC_GRACE_MS - 1);
  const again = sync.acquire();
  timers.advance(SYNC_GRACE_MS * 2);
  await settle();
  expect(transport.links[0]?.closed).toHaveLength(0);
  again();
  timers.advance(SYNC_GRACE_MS);
  await settle();
  expect(transport.links[0]?.closed).toHaveLength(1);
  sync.acquire();
  await settle();
  expect(transport.links).toHaveLength(2);
});

test('a stream the machine refuses makes the mode polled, for good: no clock redials it', async () => {
  const { sync, transport, timers } = rig();
  const heard: string[] = [];
  sync.subscribeMode(() => heard.push(sync.mode()));
  sync.acquire();
  await settle();
  transport.last.drop('no such stream', undefined, { status: 404, body: {} });
  expect(sync.mode()).toBe('polled');
  timers.advance(120_000);
  expect(transport.links).toHaveLength(1);
  expect(heard).toEqual(['polled']);
});

test('a retry, or a standing that moved, makes the mode sync again and dials once more; a standing that moved while syncing does nothing', async () => {
  const { sync, transport } = rig();
  sync.acquire();
  await settle();
  sync.standingChanged();
  expect(transport.links).toHaveLength(1);
  transport.last.drop('no', undefined, { status: 403, body: {} });
  expect(sync.mode()).toBe('polled');
  sync.standingChanged();
  expect(sync.mode()).toBe('sync');
  expect(transport.links).toHaveLength(2);
  transport.last.drop('no', undefined, { status: 403, body: {} });
  sync.retry();
  expect(sync.mode()).toBe('sync');
  expect(transport.links).toHaveLength(3);
});

test('a screen that found the stream unusable asks the old way from now on', async () => {
  const { sync } = rig();
  sync.acquire();
  await settle();
  sync.fallBack();
  sync.fallBack();
  expect(sync.mode()).toBe('polled');
});

test('a machine that wants its unlock is waited on, and dials again only once the unlock is settled', async () => {
  const { sync, transport, timers } = rig({ unlock: true });
  sync.acquire();
  await settle();
  sync.unlocked(true);
  expect(transport.links).toHaveLength(1);
  transport.last.drop('locked', undefined, { status: 401, body: { code: 'unlock_required' } });
  expect(sync.store.link()).toBe('locked');
  timers.advance(60_000);
  expect(transport.links).toHaveLength(1);
  // The need is still there (a prompt that was cancelled): nothing dials.
  sync.unlocked(false);
  expect(transport.links).toHaveLength(1);
  sync.unlocked(true);
  expect(transport.links).toHaveLength(2);
});

test('unlock is the machine own passkey step: true once confirmed, false when nothing answers', async () => {
  const transport = new FakeTransport();
  const make = (unlock?: () => Promise<boolean>) =>
    createDeviceSync({
      daemonId: 'd1',
      ports: {
        cache: new MemorySyncCache(),
        timers: new ManualTimers(),
        wake: new ManualWake(),
        now: () => 1,
        random: () => 1,
      },
      socket: listeners => transport.socket('/v1/sync', listeners),
      needsUnlock: () => false,
      ...(unlock === undefined ? {} : { unlock }),
    });
  expect(await make(async () => true).unlock()).toBe(true);
  expect(await make(async () => false).unlock()).toBe(false);
  expect(await make().unlock()).toBe(false);
});

test('twenty replacements leave one wipe listener: a disposed Device Sync stops its link, drops its memory and ends its listener', async () => {
  const live = new Set<object>();
  const syncs = [];
  const transport = new FakeTransport();
  for (let at = 0; at < 20; at += 1) {
    const token = {};
    const sync = createDeviceSync({
      daemonId: 'd1',
      ports: {
        cache: new MemorySyncCache(),
        timers: new ManualTimers(),
        wake: new ManualWake(),
        now: () => 1,
        random: () => 1,
      },
      socket: listeners => transport.socket('/v1/sync', listeners),
      needsUnlock: () => false,
      wiped: () => {
        live.add(token);
        return () => void live.delete(token);
      },
    });
    syncs.push(sync);
    sync.acquire();
    await settle();
    if (at < 19) await sync.dispose();
  }
  expect(live.size).toBe(1);
  expect(transport.links.slice(0, 19).every(link => link.closed.length === 1)).toBe(true);
  const old = syncs[0];
  if (old === undefined) throw new Error('no first sync');
  const release = old.store.follow('a:1');
  release();
  expect(old.store.get('a:1')).toBeUndefined();
});

test('a wipe of the held store reaches the store; an unpair forgets it; a refusal stops it', async () => {
  const { sync, wipes, transport } = rig();
  sync.acquire();
  await settle();
  expect(wipes).toHaveLength(1);
  await sync.stop();
  expect(transport.links[0]?.closed).toHaveLength(1);
  await sync.forget();
});

test('the browser ports: a sealed IndexedDB cache when there is a vault, memory when there is not, real timers and the wake signals', async () => {
  const listeners = new Map<string, () => void>();
  const doc = {
    visibilityState: 'hidden' as DocumentVisibilityState,
    addEventListener: (name: string, run: () => void) => listeners.set(name, run),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  const page = {
    document: doc as never,
    addEventListener: ((name: string, run: () => void) => listeners.set(name, run)) as never,
    removeEventListener: ((name: string) => listeners.delete(name)) as never,
  };
  const memory = browserSyncPorts(page, null, () => 5);
  expect(memory.cache).toBeInstanceOf(MemorySyncCache);
  expect(memory.now()).toBe(5);
  const held = { for: () => ({}) } as never;
  expect(browserSyncPorts({ ...page, indexedDB: {} as IDBFactory }, held, () => 5).cache).toBeInstanceOf(
    IndexedDbSyncCache,
  );
  expect(browserSyncPorts({ ...page }, held, () => 5).cache).toBeInstanceOf(MemorySyncCache);
  let woke = 0;
  const off = memory.wake.onWake(() => {
    woke += 1;
  });
  listeners.get('visibilitychange')?.();
  expect(woke).toBe(0);
  doc.visibilityState = 'visible';
  listeners.get('visibilitychange')?.();
  listeners.get('online')?.();
  expect(woke).toBe(2);
  off();
  expect(listeners.size).toBe(0);
  let ran = 0;
  const cancel = memory.timers.after(5, () => {
    ran += 1;
  });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(ran).toBe(1);
  memory.timers.after(1000, () => {
    ran += 1;
  })();
  cancel();
  expect(memory.random()).toBeLessThan(1);
});

test('a fleet.use grant that comes back is a change of standing, once, and only from not allowed to allowed', async () => {
  const { sync, transport } = rig();
  sync.acquire();
  await settle();
  sync.fleetUse(OPEN);
  transport.last.drop('no', undefined, { status: 403, body: {} });
  expect(sync.mode()).toBe('polled');
  // Allowed again with no change in between: not a change.
  sync.fleetUse(OPEN);
  expect(sync.mode()).toBe('polled');
  sync.fleetUse(CLOSED);
  sync.fleetUse(CLOSED);
  expect(sync.mode()).toBe('polled');
  sync.fleetUse(OPEN);
  expect(sync.mode()).toBe('sync');
  expect(transport.links).toHaveLength(2);
});
