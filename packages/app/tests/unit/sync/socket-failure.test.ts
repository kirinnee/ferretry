import { expect, test } from 'bun:test';
import { DaemonCallError } from '../../../src/client/transport.ts';
import { LinkKeeper, type SyncTransport } from '../../../src/sync/resume.ts';
import { SyncStore } from '../../../src/sync/store.ts';
import { MemorySyncCache } from '../../../src/sync/cache.ts';
import { FakeTransport, ManualTimers, ManualWake } from './support.ts';

function rig(transport: SyncTransport) {
  const timers = new ManualTimers();
  const wake = new ManualWake();
  const downs: boolean[] = [];
  const keeper = new LinkKeeper({
    transport,
    timers,
    wake,
    random: () => 1,
    onOpen: () => undefined,
    onFrame: () => undefined,
    onDown: (_reason, refused) => {
      downs.push(refused);
    },
    probe: () => false,
    isUnlockRefusal: refusal => refusal.status === 401 && refusal.body === 'unlock',
  });
  return { keeper, timers, wake, downs };
}

test('a synchronous socket error takes the same single backoff on start, retry and wake', () => {
  let calls = 0;
  const { keeper, timers, wake } = rig({
    socket: () => {
      calls += 1;
      throw new Error('socket unavailable');
    },
  });
  expect(() => keeper.start()).not.toThrow();
  expect(keeper.state).toBe('waiting');
  expect(timers.pending).toBe(1);
  expect(() => timers.advance(1000)).not.toThrow();
  expect(calls).toBe(2);
  expect(timers.pending).toBe(1);
  expect(() => wake.fire()).not.toThrow();
  expect(calls).toBe(3);
  keeper.stop();
  expect(timers.pending).toBe(0);
});

test.each([
  [new DaemonCallError(0, 'device_refused', 'refused'), 'refused'],
  [new DaemonCallError(0, 'plugin_paused', 'paused'), 'refused'],
  [new DaemonCallError(403, 'denied', 'denied'), 'refused'],
  [new DaemonCallError(404, 'unknown_route', 'missing'), 'refused'],
  [new DaemonCallError(405, 'method', 'missing'), 'refused'],
  [new DaemonCallError(401, 'unlock_required', 'unlock', 'unlock'), 'locked'],
  [new DaemonCallError(401, 'credential', 'retry'), 'waiting'],
  [new DaemonCallError(429, 'busy', 'retry'), 'waiting'],
  ['unavailable', 'waiting'],
] as const)('a thrown refusal %s has state %s', (error, state) => {
  const { keeper, timers } = rig({
    socket: () => {
      throw error;
    },
  });
  expect(() => keeper.start()).not.toThrow();
  expect(keeper.state).toBe(state);
  expect(timers.pending).toBe(state === 'waiting' ? 1 : 0);
  keeper.stop();
});

test('a socket closed before it is returned is discarded and cannot become a live handle', () => {
  let closes = 0;
  const { keeper, timers } = rig({
    socket: (_path, listeners) => {
      listeners.onClose('not allowed', 1008);
      return {
        send: () => {
          throw new Error('dead handle sent');
        },
        close: () => {
          closes += 1;
        },
      };
    },
  });
  keeper.start();
  expect(keeper.state).toBe('refused');
  expect(closes).toBe(1);
  expect(keeper.send('ignored')).toBe(false);
  expect(timers.pending).toBe(0);
  keeper.stop();
});

test('synchronous open subscribes after installation and a throwing send or close stays in the state machine', async () => {
  let sends = 0;
  const timers = new ManualTimers();
  const store = new SyncStore({
    daemonId: 'machine',
    cache: new MemorySyncCache(),
    timers,
    wake: new ManualWake(),
    now: () => 1,
    random: () => 1,
    transport: {
      socket: (_path, listeners) => {
        listeners.onOpen?.();
        return {
          send: () => {
            sends += 1;
            throw new Error('send failed');
          },
          close: () => {
            throw new Error('close failed');
          },
        };
      },
    },
  });
  store.follow('doc:a');
  await expect(store.start()).resolves.toBeUndefined();
  expect(sends).toBe(1);
  expect(store.connection()).toBe('offline');
  expect(timers.pending).toBe(1);
  await store.stop();
  expect(timers.pending).toBe(0);
});

test('a delayed structured refusal and a synchronous refusal have the same sticky result', () => {
  const transport = new FakeTransport();
  const { keeper, timers, downs } = rig(transport);
  keeper.start();
  transport.last.drop('no such stream', undefined, { status: 404, body: {} });
  expect(keeper.state).toBe('refused');
  expect(downs).toEqual([true]);
  expect(timers.pending).toBe(0);
  keeper.stop();
});
