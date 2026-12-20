import { expect, test } from 'bun:test';
import { defineEvent } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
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
    sockets: new Set(),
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
