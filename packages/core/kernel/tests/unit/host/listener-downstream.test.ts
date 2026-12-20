/** The writes every kernel listener shares: the per-frame permit, a frame's own denial, and the drain signal. */
import { expect, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import type { SocketDownstream, SocketHandler } from '../../../contract/socket.ts';
import { type SocketData, socketBehaviour } from '../../../host/listener.ts';

interface Rig {
  readonly socket: ServerWebSocket<SocketData>;
  readonly written: unknown[];
  readonly closes: number[];
  readonly handler: SocketHandler & { ended: number };
  down(): SocketDownstream;
  buffered: number;
}

async function rig(): Promise<Rig> {
  const written: unknown[] = [];
  const closes: number[] = [];
  let down: SocketDownstream | undefined;
  const handler = {
    ended: 0,
    open: async () => {},
    fromClient: () => {},
    close: () => {
      handler.ended += 1;
    },
  };
  const state = { buffered: 0 };
  const data: SocketData = {
    pending: [],
    closed: false,
    drained: new Set(),
    attach: async downstream => {
      down = downstream;
      return handler;
    },
  };
  const socket = {
    data,
    send: (frame: unknown) => written.push(frame),
    close: (code: number) => void closes.push(code),
    getBufferedAmount: () => state.buffered,
  } as unknown as ServerWebSocket<SocketData>;
  socketBehaviour.open?.(socket);
  await Bun.sleep(1);
  return {
    socket,
    written,
    closes,
    handler,
    down: () => down as SocketDownstream,
    get buffered() {
      return state.buffered;
    },
    set buffered(value: number) {
      state.buffered = value;
    },
  };
}

test('a frame whose permit says no ends the socket 4401, and is never written', async () => {
  const r = await rig();
  expect(r.down().send('a', () => false)).toBeUndefined();
  expect(r.written).toEqual([]);
  expect(r.closes).toEqual([4401]);
  expect(r.down().send('b')).toBeUndefined();
});

test('a permit that throws is a no too', async () => {
  const r = await rig();
  r.down().send('a', () => {
    throw new Error('boom');
  });
  expect(r.closes).toEqual([4401]);
});

test('a frame denied with a handler of its own is dropped unwritten and the socket stays open', async () => {
  const r = await rig();
  let denied = 0;
  expect(
    r.down().send(
      'a',
      () => false,
      () => {
        denied += 1;
      },
    ),
  ).toBe(0);
  expect(denied).toBe(1);
  expect(r.written).toEqual([]);
  expect(r.closes).toEqual([]);
  expect(
    r.down().send(
      'b',
      () => true,
      () => {
        denied += 1;
      },
    ),
  ).toBe(1);
  expect(r.written).toEqual(['b']);
});

test('drained: at once when nothing is buffered, on the socket drain when something is, never after a close', async () => {
  const r = await rig();
  let calls = 0;
  r.down().drained?.(() => {
    calls += 1;
  });
  await Bun.sleep(1);
  expect(calls).toBe(1);
  r.buffered = 10;
  const cancelled = r.down().drained?.(() => {
    calls += 10;
  });
  cancelled?.();
  r.down().drained?.(() => {
    calls += 100;
  });
  socketBehaviour.drain?.(r.socket);
  expect(calls).toBe(101);
  r.down().drained?.(() => {
    calls += 1000;
  });
  socketBehaviour.close?.(r.socket, 1000, 'bye');
  socketBehaviour.drain?.(r.socket);
  expect(calls).toBe(101);
  expect(r.handler.ended).toBe(1);
});

test('a drain listener that throws is its own failure: the others are still told, the socket stays up', async () => {
  const r = await rig();
  const told: string[] = [];
  r.buffered = 10;
  r.down().drained?.(() => {
    throw new Error('boom');
  });
  r.down().drained?.(() => void told.push('after'));
  socketBehaviour.drain?.(r.socket);
  expect(told).toEqual(['after']);
  r.buffered = 0;
  r.down().drained?.(() => {
    throw new Error('boom again');
  });
  await Bun.sleep(1);
  expect(r.closes).toEqual([]);
});
