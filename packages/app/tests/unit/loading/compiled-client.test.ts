import { expect, test } from 'bun:test';
import { defineEvent, type EventDef } from '@ferretry/kernel/contract';
import type { PluginClient, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import type { CompiledAccess } from '../../../src/loading/compiled-access.ts';
import { CompiledClient } from '../../../src/loading/compiled-client.ts';

function setup() {
  const seen: unknown[] = [];
  const tick = defineEvent('notes.tick', z.string());
  let heard: ((payload: unknown) => void) | undefined;
  let sockets: PluginSocketListeners | undefined;
  let known = true;
  const client: PluginClient = {
    call: async <T>(route: string, init?: Parameters<PluginClient['call']>[1]) => {
      seen.push(['call', route, init]);
      return 'body' as T;
    },
    callWithStatus: async <T>(route: string, init?: Parameters<PluginClient['call']>[1]) => {
      seen.push(['status', route, init]);
      return { status: 202, body: 'body' as T };
    },
    conditional: async (route, params, init) => {
      seen.push(['conditional', route, params, init]);
      return { status: 304, etag: 'example-etag' };
    },
    subscribe: <N extends string, P>(event: EventDef<N, P>, listener: (payload: P) => void) => {
      seen.push(['subscribe', event]);
      heard = listener as (payload: unknown) => void;
      return () => {
        seen.push(['stop-event']);
        heard = undefined;
      };
    },
    socket: (key, params, listeners, query) => {
      seen.push(['socket', key, params, query]);
      sockets = listeners;
      return { send: frame => seen.push(['send', frame]), close: (code, reason) => seen.push(['close', code, reason]) };
    },
  };
  const access: CompiledAccess = {
    client,
    routes: new Set(['GET /v1/notes/list', 'POST /v1/notes/new']),
    sockets: new Set(['GET /v1/notes/live']),
    events: new Map([[tick.name, tick]]),
  };
  const subject = new CompiledClient(() => (known ? access : undefined));
  return {
    subject,
    access,
    client,
    seen,
    tick,
    revoke: () => {
      known = false;
    },
    emit: (value: unknown) => heard?.(value),
    socketListeners: () => sockets,
  };
}

test('calls and conditional reads use only compiled keys and the already daemon-bound client', async () => {
  const s = setup();
  expect(await s.subject.call('POST /v1/notes/new', { body: { title: 'Example' } })).toEqual({
    status: 202,
    body: 'body',
  });
  expect(await s.subject.conditional('GET /v1/notes/list', {}, { ifNoneMatch: 'example-etag' })).toEqual({
    status: 304,
    etag: 'example-etag',
  });
  await expect(s.subject.call('GET /v1/other/list')).rejects.toMatchObject({ code: 'compiled_plugin_refused' });
  expect(() => s.subject.conditional('POST /v1/notes/new', {})).toThrow('does not allow');
  expect(s.seen).toHaveLength(2);
  s.revoke();
  await expect(s.subject.call('GET /v1/notes/list')).rejects.toMatchObject({ code: 'compiled_plugin_refused' });
  s.subject.close();
});

test('optional client capabilities stay optional without claiming a conditional transport exists', async () => {
  const s = setup();
  delete s.client.callWithStatus;
  delete s.client.conditional;
  delete s.client.socket;
  expect(await s.subject.call('GET /v1/notes/list')).toEqual({ status: 200, body: 'body' });
  expect(() => s.subject.conditional('GET /v1/notes/list', {})).toThrow('does not allow');
  expect(() =>
    s.subject.socket('GET /v1/notes/live', {}, { onFrame: () => undefined, onClose: () => undefined }),
  ).toThrow('does not allow');
  s.subject.close();
});

test('events use the compiled schema and stop when revoked or closed', () => {
  const s = setup();
  const heard: unknown[] = [];
  const stop = s.subject.subscribe('notes.tick', value => heard.push(value));
  expect(s.seen).toEqual([['subscribe', s.tick]]);
  expect(() => s.subject.subscribe('other.tick', () => undefined)).toThrow('does not allow');
  s.emit('first');
  s.revoke();
  s.emit('revoked');
  expect(heard).toEqual(['first']);
  stop();
  stop();
  s.subject.close();
  expect(s.seen).toEqual([['subscribe', s.tick], ['stop-event']]);
  expect(() => s.subject.subscribe('notes.tick', () => undefined)).toThrow('does not allow');
});

test('socket keys, parameters and query stay on the compiled client; close forwards the deliberate reason once', () => {
  const s = setup();
  const heard: unknown[] = [];
  const socket = s.subject.socket(
    'GET /v1/notes/live',
    { id: 'one' },
    {
      confirm: true,
      onOpen: () => heard.push('open'),
      onFrame: frame => heard.push(frame),
      onClose: (...args) => heard.push(args),
    },
    { after: 'two' },
  );
  expect(s.socketListeners()?.confirm).toBe(true);
  s.socketListeners()?.onOpen?.();
  s.socketListeners()?.onFrame('first');
  socket.send('outbound');
  socket.close(1000, 'finished');
  socket.close();
  socket.send('late');
  expect(heard).toEqual(['open', 'first']);
  expect(s.seen).toEqual([
    ['socket', 'GET /v1/notes/live', { id: 'one' }, { after: 'two' }],
    ['send', 'outbound'],
    ['close', 1000, 'finished'],
  ]);
  s.subject.close();
});

test('revocation stops socket delivery and sends; frame destruction closes each remaining resource once', () => {
  const s = setup();
  const heard: unknown[] = [];
  const socket = s.subject.socket(
    'GET /v1/notes/live',
    {},
    { onFrame: frame => heard.push(frame), onClose: (...args) => heard.push(args) },
  );
  s.revoke();
  s.socketListeners()?.onFrame('refused');
  socket.send('refused');
  expect(heard).toEqual([]);
  expect(s.seen.filter(input => Array.isArray(input) && input[0] === 'close')).toHaveLength(1);
  s.subject.close();
  s.subject.close();
  s.socketListeners()?.onFrame('late');
  s.socketListeners()?.onOpen?.();
  expect(heard).toEqual([]);
});

test('a socket ended synchronously by the client is never retained for a second close', () => {
  const s = setup();
  s.client.socket = (_key, _params, listeners) => {
    listeners.onClose('refused', 1008, { status: 403, body: { code: 'refused' } });
    return {
      send: () => {
        throw new Error('not sent');
      },
      close: () => {
        throw new Error('not closed twice');
      },
    };
  };
  const ended: unknown[] = [];
  const socket = s.subject.socket(
    'GET /v1/notes/live',
    {},
    { onFrame: () => undefined, onClose: (...args) => ended.push(args) },
  );
  socket.close();
  socket.send('late');
  s.subject.close();
  expect(ended).toEqual([['refused', 1008, { status: 403, body: { code: 'refused' } }]]);
});

test('closing the frame stops a live event and socket, and mutes late callbacks', () => {
  const s = setup();
  s.subject.subscribe('notes.tick', () => {
    throw new Error('not heard');
  });
  s.subject.socket(
    'GET /v1/notes/live',
    {},
    {
      onFrame: () => {
        throw new Error('not heard');
      },
      onClose: () => {
        throw new Error('not heard');
      },
    },
  );
  s.subject.close();
  s.emit('late');
  s.socketListeners()?.onClose('late');
  s.socketListeners()?.onFrame('late');
  expect(s.seen.filter(input => Array.isArray(input) && input[0] === 'stop-event')).toHaveLength(1);
  expect(s.seen.filter(input => Array.isArray(input) && input[0] === 'close')).toHaveLength(1);
});

test('a socket revoked before the transport returns it is closed once it does, and a self-closed one is not closed again', () => {
  const s = setup();
  const closed: unknown[] = [];
  s.client.socket = (_key, _params, listeners) => {
    // The transport delivers a frame while still inside the call, after the app revoked the plugin.
    s.revoke();
    listeners.onFrame('too-early');
    return { send: () => undefined, close: (code, reason) => closed.push([code, reason]) };
  };
  const heard: unknown[] = [];
  s.subject.socket('GET /v1/notes/live', {}, { onFrame: frame => heard.push(frame), onClose: () => undefined });
  expect(heard).toEqual([]);
  expect(closed).toEqual([[undefined, undefined]]);
  s.subject.close();
  expect(closed).toHaveLength(1);

  const other = setup();
  const again: unknown[] = [];
  other.client.socket = (_key, _params, listeners) => {
    listeners.onClose('gone', 1006);
    return { send: () => undefined, close: () => again.push('closed') };
  };
  other.subject.socket('GET /v1/notes/live', {}, { onFrame: () => undefined, onClose: () => undefined });
  expect(again).toEqual([]);
  other.subject.close();
});

test('a feed with none on the client hears not-live once; a revoked plugin and a closed client hear nothing more', () => {
  const s = setup();
  const heard: boolean[] = [];
  const stop = s.subject.feed(live => heard.push(live));
  expect(heard).toEqual([false]);
  stop();
  let hear: ((live: boolean) => void) | undefined;
  s.client.feed = {
    isLive: () => true,
    subscribeLive: listener => {
      hear = listener;
      return () => {
        hear = undefined;
      };
    },
  };
  const live: boolean[] = [];
  const cancel = s.subject.feed(value => live.push(value));
  hear?.(false);
  s.revoke();
  hear?.(true);
  expect(live).toEqual([true, false]);
  cancel();
  cancel();
  expect(hear).toBeUndefined();
  s.subject.close();
});

test('a socket send after revocation ends the socket instead of reaching the daemon', () => {
  const s = setup();
  const socket = s.subject.socket('GET /v1/notes/live', {}, { onFrame: () => undefined, onClose: () => undefined });
  s.revoke();
  socket.send('refused');
  socket.send('again');
  expect(s.seen.filter(item => (item as unknown[])[0] === 'send')).toEqual([]);
  s.subject.close();
});
