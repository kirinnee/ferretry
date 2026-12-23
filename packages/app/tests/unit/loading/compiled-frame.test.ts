import { expect, test } from 'bun:test';
import { defineEvent } from '@ferretry/kernel/contract';
import type { PluginClient, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { DaemonCallError } from '../../../src/client/transport.ts';
import type { CompiledAccess } from '../../../src/loading/compiled-access.ts';
import { DaemonWall, type FrameHandlers } from '../../../src/loading/wall.ts';
import { createPortClient } from '../../../src/plugin-kit/index.ts';

const handlers: FrameHandlers = {
  onDescribed: () => undefined,
  onFailed: () => undefined,
  onRendered: () => undefined,
  onBeat: () => undefined,
  onError: () => undefined,
  onResize: () => undefined,
};

function setup() {
  const calls: unknown[] = [];
  const changed = defineEvent('board.changed', z.string());
  let emit: ((payload: string) => void) | undefined;
  let known = true;
  let live = true;
  let liveHear: ((live: boolean) => void) | undefined;
  const sockets: { listeners: PluginSocketListeners; sent: unknown[]; closed: unknown[][] }[] = [];
  let why: string | undefined;
  let read = 0;
  const client: PluginClient = {
    call: async <T>() => null as T,
    callWithStatus: async <T>(key: string, init?: Parameters<PluginClient['call']>[1]) => {
      calls.push([key, init]);
      if (key.startsWith('POST'))
        throw new DaemonCallError(409, 'held', 'Held.', { code: 'held', error: 'Held.', row: 'one' });
      return { status: 202, body: { from: 'own daemon' } as T };
    },
    conditional: async (_key, params, init) => {
      calls.push(['conditional', params, init]);
      read += 1;
      return read === 1 ? { status: 200, etag: 'example-etag', body: ['one'] } : { status: 304, etag: 'example-etag' };
    },
    socket: (key, params, listeners, query) => {
      calls.push(['socket', key, params, query]);
      const raw = { listeners, sent: [] as unknown[], closed: [] as unknown[][] };
      sockets.push(raw);
      return { send: frame => raw.sent.push(frame), close: (...args) => raw.closed.push(args) };
    },
    feed: {
      isLive: () => live,
      subscribeLive: listener => {
        liveHear = listener;
        return () => {
          liveHear = undefined;
        };
      },
    },
    subscribe: (event, listener) => {
      calls.push(['listen', event.name]);
      emit = value => {
        const parsed = event.schema.safeParse(value);
        if (parsed.success) listener(parsed.data);
      };
      return () => {
        calls.push(['stop', event.name]);
        emit = undefined;
      };
    },
  };
  const access: CompiledAccess = {
    client,
    routes: new Set(['GET /v1/board/:id', 'POST /v1/board/new']),
    sockets: new Set(['GET /v1/board/live']),
    events: new Map([[changed.name, changed]]),
  };
  const wall = new DaemonWall(
    'one-daemon',
    {
      request: async () => {
        throw new Error('raw door must not be used');
      },
      listen: () => {
        throw new Error('raw feed must not be used');
      },
    },
    () => (known ? access : undefined),
    () => why,
  );
  const subject = createPortClient(message => gate.receive(message), { compiled: true });
  const gate = wall.open('notes', message => subject.receive(message), handlers);
  return {
    sockets,
    setLive: (next: boolean) => {
      live = next;
      liveHear?.(next);
    },
    heardLive: () => liveHear !== undefined,
    stale: (sentence: string) => {
      known = false;
      why = sentence;
    },
    subject,
    gate,
    wall,
    calls,
    changed,
    emit: (value: string) => emit?.(value),
    revoke: () => {
      known = false;
    },
    close: () => {
      subject.close();
      gate.close();
    },
  };
}

test('a compiled frame reaches a consumed route on its own daemon, while unknown routes are refused', async () => {
  const s = setup();
  expect(s.wall.compiled('notes')).toBe(true);
  expect(await s.subject.client.callWithStatus?.('GET /v1/board/:id', { params: { id: 'one' }, quiet: true })).toEqual({
    status: 202,
    body: { from: 'own daemon' },
  });
  expect(s.calls[0]).toMatchObject([
    'GET /v1/board/:id',
    { params: { id: 'one' }, quiet: true, signal: expect.any(AbortSignal) },
  ]);
  await expect(s.subject.client.call('GET /v1/gate/other')).rejects.toMatchObject({ code: 'compiled_plugin_refused' });
  expect(s.calls).toHaveLength(1);
  s.revoke();
  expect(s.wall.compiled('notes')).toBe(false);
  await expect(s.subject.client.call('GET /v1/board/:id', { params: { id: 'one' } })).rejects.toMatchObject({
    code: 'compiled_plugin_refused',
  });
  s.close();
});

test('the compiled transport preserves refusal bodies, conditional reads and etags', async () => {
  const s = setup();
  await expect(s.subject.client.call('POST /v1/board/new')).rejects.toMatchObject({
    status: 409,
    code: 'held',
    body: { code: 'held', error: 'Held.', row: 'one' },
  });
  expect(await s.subject.client.conditional?.('GET /v1/board/:id', { id: 'one' })).toEqual({
    status: 200,
    etag: 'example-etag',
    body: ['one'],
  });
  expect(
    await s.subject.client.conditional?.('GET /v1/board/:id', { id: 'one' }, { ifNoneMatch: 'example-etag' }),
  ).toEqual({ status: 304, etag: 'example-etag' });
  s.close();
});

test('a conditional read from a frame is quiet and ends with its caller, as a call does, whatever the frame said', async () => {
  const s = setup();
  const controller = new AbortController();
  await s.subject.client.conditional?.('GET /v1/board/:id', { id: 'one' }, { quiet: false, signal: controller.signal });
  const [, , init] = s.calls.find(call => (call as unknown[])[0] === 'conditional') as [
    string,
    unknown,
    { quiet?: boolean; signal?: AbortSignal },
  ];
  expect(init.quiet).toBe(true);
  expect(init.signal).toBeDefined();
  expect(init.signal?.aborted).toBe(false);
  // A caller that gives up on a read in flight ends it at the wall too: the next ask is cancelled, not left running.
  const gone = new AbortController();
  const pending = s.subject.client.conditional?.('GET /v1/board/:id', { id: 'one' }, { signal: gone.signal });
  gone.abort(new Error('screen closed'));
  await expect(pending).rejects.toThrow('screen closed');
  s.close();
});

test('a compiled event subscription is scoped, uses the parent schema and releases on teardown', () => {
  const s = setup();
  const heard: string[] = [];
  s.subject.client.subscribe(s.changed, value => heard.push(value));
  s.emit('one');
  s.revoke();
  s.emit('refused');
  expect(heard).toEqual(['one']);
  s.close();
  expect(s.calls).toEqual([
    ['listen', 'board.changed'],
    ['stop', 'board.changed'],
  ]);
});

test('claiming compiled mode does not grant a door that the parent did not provide', async () => {
  const wall = new DaemonWall('one', {
    request: async () => {
      throw new Error('not sent');
    },
    listen: () => () => undefined,
  });
  const subject = createPortClient(message => gate.receive(message), { compiled: true });
  const gate = wall.open('notes', message => subject.receive(message), handlers);
  await expect(subject.client.call('GET /v1/board/one')).rejects.toMatchObject({ code: 'compiled_plugin_refused' });
  subject.close();
  gate.close();
});

test('a plugin the app must be updated for says so, in its own sentence, to a conditional read and a call', async () => {
  const s = setup();
  s.stale('This app does not know notes 9.0.0. Update the app.');
  await expect(s.subject.client.call('GET /v1/board/:id', { params: { id: 'one' } })).rejects.toMatchObject({
    code: 'compiled_plugin_refused',
    message: 'This app does not know notes 9.0.0. Update the app.',
  });
  await expect(s.subject.client.conditional?.('GET /v1/board/:id', { id: 'one' })).rejects.toMatchObject({
    message: 'This app does not know notes 9.0.0. Update the app.',
  });
  s.close();
});

const SOCKET = 'GET /v1/board/live';
const listenersOf = () => {
  const heard: unknown[] = [];
  return {
    heard,
    listeners: {
      onOpen: () => heard.push('open'),
      onFrame: (frame: string | Uint8Array) => heard.push(frame),
      onClose: (...args: unknown[]) => heard.push(['close', ...args]),
    },
  };
};

test('a compiled socket opens on the compiled key, carries strings and bytes both ways, and closes with its reason', () => {
  const s = setup();
  const one = listenersOf();
  const socket = s.subject.client.socket?.(SOCKET, { id: 'one' }, { ...one.listeners, confirm: true }, { after: '2' });
  expect(s.calls).toEqual([['socket', SOCKET, { id: 'one' }, { after: '2' }]]);
  // A frame cannot claim a person pressed anything: the confirm flag never reaches the daemon's client.
  expect(s.sockets[0]?.listeners.confirm).toBeUndefined();
  s.sockets[0]?.listeners.onOpen?.();
  s.sockets[0]?.listeners.onFrame('text');
  s.sockets[0]?.listeners.onFrame(new Uint8Array([1, 2]));
  socket?.send('out');
  socket?.send(new Uint8Array([3]));
  socket?.close(1000, 'finished');
  socket?.close();
  socket?.send('late');
  expect(one.heard).toEqual(['open', 'text', new Uint8Array([1, 2])]);
  expect(s.sockets[0]?.sent).toEqual(['out', new Uint8Array([3])]);
  expect(s.sockets[0]?.closed).toEqual([[1000, 'finished']]);
  s.close();
});

test('the daemon ending a socket reaches the frame with its code and refusal, once', () => {
  const s = setup();
  const one = listenersOf();
  const socket = s.subject.client.socket?.(SOCKET, {}, one.listeners);
  s.sockets[0]?.listeners.onClose('refused', 1008, { status: 403, body: { code: 'step_up' } });
  s.sockets[0]?.listeners.onFrame('after');
  socket?.send('after');
  socket?.close();
  expect(one.heard).toEqual([['close', 'refused', 1008, { status: 403, body: { code: 'step_up' } }]]);
  expect(s.sockets[0]?.sent).toEqual([]);
  s.close();
});

test('a socket the app did not compile, a ninth parameter-less over-cap open and a bad query are each refused without a raw open', () => {
  const s = setup();
  const unknown = listenersOf();
  s.subject.client.socket?.('GET /v1/other/live', {}, unknown.listeners);
  expect(unknown.heard).toEqual([['close', 'This app does not allow this plugin request.', 1008]]);
  const kept = [0, 1, 2, 3].map(() => s.subject.client.socket?.(SOCKET, {}, listenersOf().listeners));
  expect(kept).toHaveLength(4);
  const over = listenersOf();
  s.subject.client.socket?.(SOCKET, {}, over.listeners);
  expect(over.heard).toEqual([['close', 'This app does not allow this plugin socket.', 1008]]);
  expect(s.sockets).toHaveLength(4);
  s.gate.receive({
    kind: 'socket-open',
    id: 99,
    key: SOCKET,
    params: {},
    query: Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`k${index}`, 'v'])),
  });
  expect(s.sockets).toHaveLength(4);
  s.gate.receive({ kind: 'socket-open', id: 0, key: SOCKET, params: {} });
  expect(s.sockets).toHaveLength(4);
  s.close();
});

test('a socket that ends while it is still opening is not kept, and a revoked plugin hears its named refusal', () => {
  const s = setup();
  const client = s.wall.compiled('notes');
  expect(client).toBe(true);
  s.stale('This app does not know notes 9.0.0. Update the app.');
  const refused = listenersOf();
  s.subject.client.socket?.(SOCKET, {}, refused.listeners);
  expect(refused.heard).toEqual([['close', 'This app does not know notes 9.0.0. Update the app.', 1008]]);
  s.close();
});

test('closing the frame closes its raw sockets and tells a still-listening socket it ended', () => {
  const s = setup();
  const one = listenersOf();
  s.subject.client.socket?.(SOCKET, {}, one.listeners);
  s.gate.close();
  expect(s.sockets[0]?.closed).toHaveLength(1);
  s.subject.close();
  expect(one.heard).toEqual([['close', 'This plugin view has closed.']]);
  const late = listenersOf();
  const dead = s.subject.client.socket?.(SOCKET, {}, late.listeners);
  dead?.send('x');
  dead?.close();
  return Promise.resolve().then(() => {
    expect(late.heard).toEqual([['close', 'This plugin view has closed.']]);
    expect(s.subject.client.feed?.subscribeLive(() => undefined)).toBeInstanceOf(Function);
  });
});

test('the feed is shared context: told its state at once, on every change, and released with the last listener', () => {
  const s = setup();
  const heard: boolean[] = [];
  const stop = s.subject.client.feed?.subscribeLive(live => heard.push(live));
  const second = s.subject.client.feed?.subscribeLive(() => undefined);
  expect(s.subject.client.feed?.isLive()).toBe(true);
  s.setLive(false);
  expect(s.subject.client.feed?.isLive()).toBe(false);
  s.setLive(true);
  expect(heard).toEqual([true, false, true]);
  second?.();
  expect(s.heardLive()).toBe(true);
  stop?.();
  expect(s.heardLive()).toBe(false);
  s.gate.receive({ kind: 'feed-listen' });
  s.gate.receive({ kind: 'feed-listen' });
  expect(s.heardLive()).toBe(true);
  s.revoke();
  s.setLive(false);
  expect(heard).toEqual([true, false, true]);
  s.close();
  expect(s.heardLive()).toBe(false);
});

test('a client with no feed hears not-live once, and a revoked plugin hears nothing', () => {
  const s = setup();
  s.revoke();
  s.gate.receive({ kind: 'feed-listen' });
  expect(s.heardLive()).toBe(false);
  s.close();
});

test('an event the app did not compile is never listened to, and a port that throws on close does not stop the rest', () => {
  const s = setup();
  s.gate.receive({ kind: 'listen', event: 'notes.unknown' });
  expect(s.calls).toEqual([]);
  const one = listenersOf();
  const sends: unknown[] = [];
  const throwing = createPortClient(
    message => {
      sends.push(message);
      if (message.kind === 'socket-close') throw new Error('port gone');
    },
    { compiled: true },
  );
  throwing.client.socket?.(SOCKET, {}, one.listeners);
  throwing.close();
  expect(one.heard).toEqual([['close', 'This plugin view has closed.']]);
  s.close();
});

test('a socket frame over one MiB is dropped before it reaches the daemon', () => {
  const s = setup();
  const socket = s.subject.client.socket?.(SOCKET, {}, listenersOf().listeners);
  socket?.send('x'.repeat(1024 * 1024 + 1));
  socket?.send(new Uint8Array(1024 * 1024 + 1));
  socket?.send('fine');
  expect(s.sockets[0]?.sent).toEqual(['fine']);
  s.close();
});

test('a hook host answer reaches the frame handler of its gate, and only while the gate is open', () => {
  const answers: unknown[] = [];
  const wall = new DaemonWall('one', {
    request: async () => ({ status: 200, body: null }),
    listen: () => () => undefined,
  });
  const gate = wall.open('notes', () => undefined, {
    ...handlers,
    onHookResult: (id, result) => answers.push([id, result]),
  });
  gate.receive({ kind: 'hook-result', id: 3, result: [{ kind: 'text', text: 'x' }] });
  gate.receive({ kind: 'hook-result', id: -1, result: null });
  const bare = wall.open('notes', () => undefined, handlers);
  bare.receive({ kind: 'hook-result', id: 4, result: 1 });
  gate.close();
  gate.receive({ kind: 'hook-result', id: 5, result: 1 });
  expect(answers).toEqual([[3, [{ kind: 'text', text: 'x' }]]]);
});
