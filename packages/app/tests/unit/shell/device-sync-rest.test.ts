/** A tab nobody looks at holds no place for Device Sync, and shown again it has what it missed, once. */
import { expect, test } from 'bun:test';
import { createDeviceSync, SYNC_GRACE_MS } from '../../../src/shell/device-sync.ts';
import { createTabRest, TAB_REST_MS } from '../../../src/shell/tab-rest.ts';
import { MemorySyncCache } from '../../../src/sync/cache.ts';
import { WAKE_PROBE_MS } from '../../../src/sync/resume.ts';
import { FakeTransport, ManualTimers, ManualWake } from '../sync/support.ts';

const LOG = 'conversation:f1';
const v = (seq: number, epoch = 1) => ({ epoch, seq });
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

const rig = (hidden = false) => {
  const transport = new FakeTransport();
  const timers = new ManualTimers();
  const wake = new ManualWake();
  const seen = new Set<() => void>();
  const page = { hidden };
  const tab = createTabRest({
    hidden: () => page.hidden,
    onVisibility: listener => {
      seen.add(listener);
      return () => seen.delete(listener);
    },
    after: (ms, run) => timers.after(ms, run),
  });
  const sync = createDeviceSync({
    daemonId: 'd1',
    ports: { cache: new MemorySyncCache(), timers, wake, tab, now: () => 1000, random: () => 1 },
    socket: listeners => transport.socket('/v1/sync', listeners),
    needsUnlock: refusal => refusal.status === 401,
  });
  const see = async (next: boolean): Promise<void> => {
    page.hidden = next;
    // The page tells both: the rule of the rest, and the link's own look after a wake.
    for (const listener of seen) listener();
    if (!next) wake.fire();
    await settle();
  };
  const hideFor = async (ms: number): Promise<void> => {
    await see(true);
    timers.advance(ms);
    await settle();
  };
  /** The places this tab holds now for Device Sync, as the machine counts them: dialled and not closed by either end. */
  const gone = new Set<object>();
  const held = (): number => transport.links.filter(link => link.closed.length === 0 && !gone.has(link)).length;
  const drop = (...said: Parameters<(typeof transport.last)['drop']>): void => {
    gone.add(transport.last);
    transport.last.drop(...said);
  };
  return { sync, transport, timers, tab, held, drop, hideFor, show: () => see(false) };
};

/** A chat on screen with two lines of its log. */
const chat = async (r: ReturnType<typeof rig>) => {
  const release = r.sync.acquire();
  r.sync.store.follow(LOG);
  await settle();
  r.transport.last.open();
  r.transport.last.frame({ t: 'sync-reset', object: LOG, version: v(2), snapshot: ['one', 'two'], more: false });
  return release;
};
const append = (seq: number, item: string, epoch = 1) => ({
  t: 'sync-change',
  object: LOG,
  version: v(seq, epoch),
  change: { op: 'append', items: [item] },
});

test('hidden for 30 s the place is free; shown again it is dialled at once and only what was missed is asked for', async () => {
  const r = rig();
  await chat(r);
  await r.hideFor(TAB_REST_MS - 1);
  expect(r.held()).toBe(1);
  r.timers.advance(1);
  await settle();
  expect(r.held()).toBe(0);
  // Nothing dials behind the screen, and the copy stays.
  r.timers.advance(8 * 60 * 60_000);
  await settle();
  expect(r.transport.links).toHaveLength(1);
  expect(r.sync.store.get(LOG)?.value).toEqual(['one', 'two']);

  await r.show();
  // No clock moved: at once.
  expect(r.held()).toBe(1);
  expect(r.transport.links).toHaveLength(2);
  r.transport.last.open();
  expect(r.transport.last.sent.map(text => JSON.parse(text))).toEqual([
    { t: 'sync-subscribe', objects: [{ id: LOG, from: v(2) }] },
  ]);
  r.transport.last.frame(append(3, 'three'));
  r.transport.last.frame(append(3, 'three'));
  expect(r.sync.store.get(LOG)).toMatchObject({ status: 'live', value: ['one', 'two', 'three'] });
});

test('hidden and shown quickly, and a tab with something under way, keep the one link', async () => {
  const r = rig();
  await chat(r);
  await r.hideFor(TAB_REST_MS - 1);
  await r.show();
  // The look at the link after any wake, answered.
  r.transport.last.frame({ t: 'sync-idle', object: LOG, version: v(2) });
  const call = r.tab.keep();
  await r.hideFor(TAB_REST_MS * 10);
  expect(r.held()).toBe(1);
  expect(r.transport.links).toHaveLength(1);
  call();
  r.timers.advance(TAB_REST_MS);
  await settle();
  expect(r.held()).toBe(0);
});

test('the machine restarted while the tab was hidden: shown again the chat is the machine’s own, whole', async () => {
  const r = rig();
  await chat(r);
  await r.hideFor(TAB_REST_MS);
  await r.show();
  r.transport.last.open();
  r.transport.last.frame({
    t: 'sync-reset',
    object: LOG,
    version: v(1, 2),
    snapshot: ['one', 'two', 'three'],
    more: false,
  });
  expect(r.sync.store.get(LOG)).toMatchObject({ status: 'live', value: ['one', 'two', 'three'] });
});

test('no place is free when it is shown: the chat stays, the link says it waits, and it asks again until one is', async () => {
  const r = rig();
  await chat(r);
  await r.hideFor(TAB_REST_MS);
  await r.show();
  for (let turn = 0; turn < 3; turn += 1) {
    r.drop('the relay has no free place', 1013);
    expect(r.sync.store.link()).toBe('waiting');
    expect(r.sync.store.get(LOG)).toMatchObject({ status: 'stale', value: ['one', 'two'] });
    r.timers.advance(15_000);
    await settle();
    expect(r.held()).toBe(1);
  }
  r.transport.last.open();
  r.transport.last.frame(append(3, 'three'));
  expect(r.sync.store.get(LOG)?.value).toEqual(['one', 'two', 'three']);
});

test('the retries had grown long before it was hidden: shown again a dial that fails is tried again soon', async () => {
  const r = rig();
  await chat(r);
  for (let turn = 0; turn < 6; turn += 1) {
    r.drop('the machine is away', 1006);
    r.timers.advance(15_000);
  }
  await r.hideFor(TAB_REST_MS);
  await r.show();
  r.drop('the relay has no free place', 1013);
  r.timers.advance(1_000);
  expect(r.held()).toBe(1);
});

test('shown again the chat is not called old for the moment the dial takes, only once the machine stays silent', async () => {
  const r = rig();
  await chat(r);
  const said: (string | undefined)[] = [];
  r.sync.store.subscribe(() => said.push(r.sync.store.get(LOG)?.status));
  await r.hideFor(TAB_REST_MS);
  await r.show();
  r.transport.last.open();
  r.transport.last.frame({ t: 'sync-idle', object: LOG, version: v(2) });
  r.timers.advance(WAKE_PROBE_MS);
  expect(new Set(said)).toEqual(new Set(['live']));

  await r.hideFor(TAB_REST_MS);
  await r.show();
  r.transport.last.open();
  r.timers.advance(WAKE_PROBE_MS - 1);
  expect(r.sync.store.get(LOG)?.status).toBe('live');
  r.timers.advance(1);
  expect(r.sync.store.get(LOG)?.status).toBe('stale');
});

test('a machine that is left while the tab is hidden leaves no copy that is called live', async () => {
  const r = rig();
  await chat(r);
  await r.hideFor(TAB_REST_MS);
  await r.sync.stop();
  expect(r.sync.store.get(LOG)?.status).toBe('stale');
});

test('the unlock ran out while it was hidden: shown again the link is locked, not lost, and the unlock brings the rest', async () => {
  const r = rig();
  await chat(r);
  await r.hideFor(9 * 60 * 60_000);
  await r.show();
  r.drop('unlock first', undefined, { status: 401, body: { code: 'unlock_required' } });
  expect(r.sync.store.link()).toBe('locked');
  expect(r.sync.mode()).toBe('sync');
  r.timers.advance(60_000);
  expect(r.transport.links).toHaveLength(2);
  r.sync.unlocked(true);
  expect(r.held()).toBe(1);
  r.transport.last.open();
  r.transport.last.frame(append(3, 'three'));
  expect(r.sync.store.get(LOG)?.value).toEqual(['one', 'two', 'three']);
});

test('a tab opened behind another one dials, rests, and has its link back when it is looked at', async () => {
  const r = rig(true);
  r.timers.advance(TAB_REST_MS);
  r.sync.acquire();
  await settle();
  expect(r.transport.links).toHaveLength(0);
  await r.show();
  expect(r.held()).toBe(1);
});

test('nobody wants the stream any more when the tab is shown: nothing dials', async () => {
  const r = rig();
  const release = await chat(r);
  await r.hideFor(TAB_REST_MS);
  release();
  r.timers.advance(SYNC_GRACE_MS);
  await settle();
  await r.show();
  expect(r.transport.links).toHaveLength(1);
});

test('a machine that refused this device, or was unpaired, while the tab was hidden is not dialled when it is shown', async () => {
  for (const end of ['stop', 'forget', 'dispose'] as const) {
    const r = rig();
    await chat(r);
    await r.hideFor(TAB_REST_MS);
    await r.sync[end]();
    await r.show();
    expect(r.transport.links).toHaveLength(1);
  }
});

test('the chat’s own words are dialled in the very moment it is shown, before the streams that wait for them', async () => {
  const r = rig();
  await chat(r);
  await r.hideFor(TAB_REST_MS);
  expect(r.sync.store.connection()).toBe('offline');
  // No turn of the event loop between the two: with one place free, the chat gets it. Nor does a count say that it failed.
  void r.show();
  expect(r.held()).toBe(1);
  expect(r.sync.store.connection()).toBe('connecting');
});
