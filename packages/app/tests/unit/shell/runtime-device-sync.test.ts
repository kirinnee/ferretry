/**
 * THE SHELL'S ONE DEVICE SYNC PER MACHINE: made when the machine's client is made, not started until a screen wants it, its
 * stream opened through the machine's own client, ended when the machine is unpaired or refuses this device, and wiped with
 * the held store.
 */
import { expect, test } from 'bun:test';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { HeldStores } from '../../../src/storage/held-store.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { MemorySyncCache } from '../../../src/sync/cache.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';
import { ManualTimers, ManualWake } from '../sync/support.ts';

const surfaces: SurfaceEntry[] = CORE.map(entry => {
  if (entry.id === 'kernel')
    (entry.manifest as unknown as { actions: unknown }).actions = { routes: [], sockets: [{ key: 'GET /v1/sync' }] };
  return entry;
});
const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};
const live = (request: TransportRequest) =>
  request.path === '/v1/plugins' ? json(inventoryOf(surfaces)) : json({ protocol: 1, version: '5.0.0' });

function rig(
  answer: ConstructorParameters<typeof FakeTransport>[0] = live,
  withSync = true,
  passkey?: ConstructorParameters<typeof ShellRuntime>[0]['passkey'],
) {
  const timers = new ManualTimers();
  const held = new HeldStores(new MemoryHeldBacking(), () => 1);
  const transport = new FakeTransport(answer);
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    surfaces,
    daemons,
    connect: async () => transport,
    held,
    ...(passkey === undefined ? {} : { passkey }),
    ...(withSync
      ? {
          sync: {
            cache: new MemorySyncCache(),
            timers,
            wake: new ManualWake(),
            now: () => 1,
            random: () => 1,
          },
        }
      : {}),
  });
  return { held, transport, daemons, runtime, timers };
}
const syncSockets = (transport: FakeTransport) => transport.sockets.filter(socket => socket.path === '/v1/sync');

test('a machine has one Device Sync once it is connected, and it dials nothing until a screen acquires it', async () => {
  const { runtime, transport } = rig();
  expect(runtime.deviceSync('d1')).toBeUndefined();
  runtime.connection('d1');
  await settle();
  const sync = runtime.deviceSync('d1');
  expect(sync).toBeDefined();
  expect(runtime.deviceSync('d1')).toBe(sync);
  expect(syncSockets(transport)).toHaveLength(0);
  sync?.acquire();
  await settle();
  expect(syncSockets(transport)).toHaveLength(1);
});

test('no sync ports, no Device Sync: every screen asks the way it always did', async () => {
  const { runtime } = rig(live, false);
  runtime.connection('d1');
  await settle();
  expect(runtime.deviceSync('d1')).toBeUndefined();
});

test('an unpair ends the stream and forgets the machine; another machine is untouched', async () => {
  const { runtime, transport, daemons } = rig();
  runtime.connection('d1');
  await settle();
  runtime.deviceSync('d1')?.acquire();
  await settle();
  daemons.remove('d1');
  await settle();
  expect(runtime.deviceSync('d1')).toBeUndefined();
  expect(syncSockets(transport).every(socket => socket.closed)).toBe(true);
});

test('a machine that refuses this device (4403) has its stream stopped', async () => {
  const { runtime } = rig(() => {
    throw new RelaySessionError('unknown device credential', RELAY_CLOSE_CODES.authRejected);
  });
  runtime.connection('d1');
  await settle();
  expect(runtime.isRefused('d1')).toBe(true);
});

const reset = (object: string, snapshot: unknown) =>
  JSON.stringify({ t: 'sync-reset', object, version: { epoch: 1, seq: 1 }, snapshot, more: false });

test('a machine that refuses this device leaves no row of before, held or drawn, and a late frame of the old stream brings none back', async () => {
  let refuse = false;
  const { runtime, transport } = rig(request => {
    if (refuse && request.path !== '/v1/plugins') throw new RelaySessionError('no', RELAY_CLOSE_CODES.authRejected);
    return live(request);
  });
  runtime.connection('d1');
  await settle();
  const sync = runtime.deviceSync('d1');
  sync?.acquire();
  sync?.store.follow('fleet:rows');
  await settle();
  const socket = syncSockets(transport)[0];
  socket?.listeners.onOpen?.();
  socket?.listeners.onFrame(reset('fleet:rows', { a: { name: 'ada' } }));
  expect(sync?.store.get('fleet:rows')?.value).toEqual({ a: { name: 'ada' } });
  const generation = sync?.store.get('fleet:rows')?.generation ?? 0;
  refuse = true;
  transport.dropFeed(4403);
  await settle();
  expect(runtime.isRefused('d1')).toBe(true);
  expect(sync?.store.get('fleet:rows')?.value).toBeUndefined();
  expect(sync?.store.get('fleet:rows')?.generation).toBeGreaterThan(generation);
  socket?.listeners.onFrame(reset('fleet:rows', { a: { name: 'ada' } }));
  expect(sync?.store.get('fleet:rows')?.value).toBeUndefined();
});

test("a locked list's Unlock press is the shell's own passkey step for that machine, and nothing waits on it without a handler", async () => {
  const { runtime } = rig();
  runtime.connection('d1');
  await settle();
  // No passkey handler and no unasked need: the step has nothing to confirm, and says so.
  expect(await runtime.deviceSync('d1')?.unlock()).toBe(false);
});

test('a locked machine left alone dials ONCE; cancelling the unlock dials nothing; only a confirmed unlock dials again', async () => {
  let confirmed = false;
  let settled: (() => void) | undefined;
  const handler = {
    need: (refusal: { status: number; body: unknown }) =>
      refusal.status === 401 ? ({ kind: 'unlock' } as const) : undefined,
    confirm: async () => confirmed,
    ask: async () => false,
    focus: () => undefined,
    locked: () => [],
    subscribe: (listener: () => void) => {
      settled = listener;
      return () => undefined;
    },
  };
  const { runtime, transport, timers } = rig(live, true, () => ({ handler, Prompts: () => null }) as never);
  runtime.connection('d1');
  await settle();
  const sync = runtime.deviceSync('d1');
  sync?.acquire();
  await settle();
  expect(syncSockets(transport)).toHaveLength(1);
  syncSockets(transport)[0]?.listeners.onClose('locked', undefined, { status: 401, body: { code: 'unlock_required' } });
  await settle();
  expect(sync?.store.link()).toBe('locked');
  expect(runtime.unaskedNeed('d1')).toEqual({ kind: 'unlock' });
  // Left alone, however long: no clock redials it, and the bar being raised redials nothing.
  timers.advance(10 * 60_000);
  await settle();
  expect(syncSockets(transport)).toHaveLength(1);
  // A prompt that settles without a confirm (the person cancelled) dials nothing either.
  settled?.();
  expect(await sync?.unlock()).toBe(false);
  await settle();
  expect(syncSockets(transport)).toHaveLength(1);
  // The confirm clears the need, and the stream dials again once.
  confirmed = true;
  expect(await sync?.unlock()).toBe(true);
  await settle();
  expect(runtime.unaskedNeed('d1')).toBeUndefined();
  expect(syncSockets(transport)).toHaveLength(2);
});

const grantsAnswer = (fleetUse: boolean) =>
  json({
    capabilities: [
      {
        capability: 'fleet',
        use: fleetUse,
        configure: false,
        granted: { use: fleetUse, configure: false },
        useRefusal: fleetUse ? 'granted' : 'not-granted',
        configureRefusal: 'not-granted',
        mayGrant: false,
        origin: 'default',
      },
    ],
    governed: true,
    hostLocal: false,
    steppedUp: false,
  });

test('a fleet.use grant that comes back asks the refused stream again, once', async () => {
  let fleetUse = false;
  const { runtime, transport } = rig(request =>
    request.path === '/v1/grants' ? grantsAnswer(fleetUse) : live(request),
  );
  runtime.connection('d1');
  await settle();
  const sync = runtime.deviceSync('d1');
  sync?.acquire();
  await settle();
  expect(syncSockets(transport)).toHaveLength(1);
  syncSockets(transport)[0]?.listeners.onClose('refused', undefined, { status: 403, body: {} });
  await settle();
  expect(sync?.mode()).toBe('polled');
  // The grant is still not there after another read: nothing is asked again.
  runtime.noteConfirmed('d1');
  await settle();
  expect(syncSockets(transport)).toHaveLength(1);
  fleetUse = true;
  runtime.noteConfirmed('d1');
  await settle();
  expect(sync?.mode()).toBe('sync');
  expect(syncSockets(transport)).toHaveLength(2);
});

test('a page with no Device Sync on it learns the lock from its refused feed: reachable with Unlock, not "Offline"', async () => {
  const handler = {
    need: (refusal: { status: number }) => (refusal.status === 401 ? ({ kind: 'unlock' } as const) : undefined),
    confirm: async () => true,
    ask: async () => false,
    focus: () => undefined,
    locked: () => [],
    subscribe: () => () => undefined,
  };
  const { runtime, transport } = rig(live, false, () => ({ handler, Prompts: () => null }) as never);
  runtime.connection('d1');
  await settle();
  expect(runtime.online('d1')).toBe(false); // the feed has not opened: what a phone's Settings page saw for ever
  transport.refuseFeed({ status: 401, body: { code: 'unlock_required' } });
  expect(runtime.unaskedNeed('d1')).toEqual({ kind: 'unlock' });
  expect(runtime.online('d1')).toBe(true);
  expect(await runtime.confirmUnasked('d1')).toBe(true);
  expect(runtime.unaskedNeed('d1')).toBeUndefined();
});

test('a locked machine that sent an empty list offers no Unlock, which would lead nowhere; with its list back it does', async () => {
  let entries: SurfaceEntry[] = [];
  const handler = {
    need: (refusal: { status: number }) => (refusal.status === 401 ? ({ kind: 'unlock' } as const) : undefined),
    confirm: async () => true,
    ask: async () => false,
    focus: () => undefined,
    locked: () => [],
    subscribe: () => () => undefined,
  };
  const { runtime, transport } = rig(
    request =>
      request.path === '/v1/plugins'
        ? json(inventoryOf(entries))
        : request.path === '/v1/grants'
          ? json({ code: 'unlock_required' }, 401) // a locked machine refuses this read too
          : live(request),
    false,
    () => ({ handler, Prompts: () => null }) as never,
  );
  runtime.connection('d1');
  await settle();
  transport.refuseFeed({ status: 401, body: { code: 'unlock_required' } });
  expect(runtime.unaskedNeed('d1')).toBeUndefined();
  expect(runtime.online('d1')).toBe(true); // it answered: never "Offline"
  entries = surfaces;
  transport.reconnect();
  await settle();
  expect(runtime.unaskedNeed('d1')).toEqual({ kind: 'unlock' });
});
