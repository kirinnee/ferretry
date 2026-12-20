import { describe, expect, test } from 'bun:test';
import { defineEvent as event } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { createPortClient, type ClientMessage } from '../../../src/plugin-kit/index.ts';

function setup() {
  const sent: ClientMessage[] = [];
  const subject = createPortClient(message => sent.push(message));
  return { ...subject, sent };
}

describe('the frame PluginClient', () => {
  test('abort and close still settle when the message port has already stopped accepting messages', async () => {
    const subject = createPortClient(message => {
      if (message.kind === 'cancel' || message.kind === 'unlisten') throw new Error('port gone');
    });
    subject.client.subscribe(event('notes.changed', z.string()), () => undefined);
    const controller = new AbortController();
    const pending = subject.client.call('GET /v1/notes/list', { signal: controller.signal }).catch(error => error);
    controller.abort(new Error('screen closed'));
    expect(await pending).toMatchObject({ message: 'screen closed' });
    const closing = subject.client.call('GET /v1/notes/list').catch(error => error);
    expect(() => subject.close()).not.toThrow();
    expect(await closing).toMatchObject({ code: 'plugin_frame_closed' });
  });

  test('correlates concurrent requests and encodes parameters, query and bodies without a daemon address', async () => {
    // Arrange
    const subject = setup();
    // Act
    const first = subject.client.call('GET /v1/notes/:id', { params: { id: 'two words' }, query: { before: '3' } });
    const second = subject.client.callWithStatus?.('POST /v1/notes/new', { body: { title: 'Hello' } });
    subject.receive({ kind: 'response', id: 1, status: 202, body: { held: true } });
    subject.receive({ kind: 'response', id: 0, status: 200, body: { text: 'First' } });
    // Assert
    expect(await first).toEqual({ text: 'First' });
    expect(await second).toEqual({ status: 202, body: { held: true } });
    expect(subject.sent).toEqual([
      { kind: 'request', id: 0, method: 'GET', path: '/v1/notes/two%20words', query: { before: '3' } },
      { kind: 'request', id: 1, method: 'POST', path: '/v1/notes/new', body: { title: 'Hello' } },
    ]);
    subject.close();
  });

  test.each(['missing', '', 'GET https://example.test/x', 'GET /x y'])('rejects an invalid route: %s', async route => {
    const subject = setup();
    await expect(subject.client.call(route)).rejects.toBeInstanceOf(TypeError);
    expect(subject.sent).toEqual([]);
    subject.close();
  });

  test.each([undefined, '.', '..', 'a/b'])('rejects a missing or unsafe path segment: %s', async id => {
    const subject = setup();
    await expect(
      subject.client.call('GET /v1/notes/:id', { params: id === undefined ? {} : { id } }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(subject.sent).toEqual([]);
    subject.close();
  });

  test.each([0, 403, 409, 500])('preserves refusal status, code, message and body (%s)', async status => {
    const subject = setup();
    const body = { code: 'held', error: 'Wait for approval.', detail: 'row-1' };
    const pending = subject.client.call('POST /v1/notes/new');
    const settled = pending.catch(error => error);
    subject.receive({ kind: 'response', id: 0, status, body });
    expect(await settled).toMatchObject({
      name: 'DaemonCallError',
      status,
      code: 'held',
      message: 'Wait for approval.',
      body,
    });
    subject.close();
  });

  test('uses fixed fallback details for a refusal with a non-object body', async () => {
    const subject = setup();
    const pending = subject.client.callWithStatus?.('GET /v1/notes/list');
    const settled = pending?.catch(error => error);
    subject.receive({ kind: 'response', id: 0, status: 503, body: null });
    expect(await settled).toMatchObject({ status: 503, code: 'http_503', message: 'The request did not complete.' });
    subject.close();
  });

  test('ignores malformed, unknown and duplicate responses', async () => {
    const subject = setup();
    const pending = subject.client.call('GET /v1/notes/list');
    for (const message of [
      null,
      'text',
      {},
      { kind: 'response', id: 0, status: '200', body: 'bad' },
      { kind: 'response', id: 0, status: 200, body: 'bad', daemon: 'other' },
      { kind: 'response', id: 17, status: 200, body: 'other' },
    ])
      subject.receive(message);
    subject.receive({ kind: 'response', id: 0, status: 200, body: 'good' });
    subject.receive({ kind: 'response', id: 0, status: 200, body: 'duplicate' });
    expect(await pending).toBe('good');
    subject.close();
  });

  test.each([undefined, null, {}, { safeParse: 3 }])(
    'rejects a missing payload schema before registering a subscription: %p',
    schema => {
      const subject = setup();
      expect(() =>
        subject.client.subscribe({ kind: 'event', name: 'notes.changed', schema } as never, () => undefined),
      ).toThrow('needs a payload schema');
      expect(subject.sent).toEqual([]);
      const heard: string[] = [];
      const off = subject.client.subscribe(event('notes.changed', z.string()), payload => heard.push(payload));
      subject.receive({ kind: 'event', event: 'notes.changed', payload: 'valid' });
      expect(heard).toEqual(['valid']);
      expect(subject.sent).toEqual([{ kind: 'listen', event: 'notes.changed' }]);
      off();
      subject.close();
    },
  );

  test('shares a remote event subscription and validates each local payload', () => {
    const subject = setup();
    const changed = event('notes.changed', z.object({ title: z.string() }));
    const first: unknown[] = [],
      second: unknown[] = [];
    const offFirst = subject.client.subscribe(changed, input => first.push(input));
    const offSecond = subject.client.subscribe(changed, input => second.push(input));
    expect(subject.sent).toEqual([{ kind: 'listen', event: changed.name }]);
    subject.receive({ kind: 'event', event: 'notes.unknown', payload: { title: 'Other' } });
    subject.receive({ kind: 'event', event: changed.name, payload: { title: 1 } });
    subject.receive({ kind: 'event', event: changed.name, payload: { title: 'Good' } });
    offFirst();
    offFirst();
    subject.receive({ kind: 'event', event: changed.name, payload: { title: 'Later' } });
    expect(first).toEqual([{ title: 'Good' }]);
    expect(second).toEqual([{ title: 'Good' }, { title: 'Later' }]);
    expect(subject.sent).toHaveLength(1);
    offSecond();
    offSecond();
    expect(subject.sent).toEqual([
      { kind: 'listen', event: changed.name },
      { kind: 'unlisten', event: changed.name },
    ]);
    subject.close();
  });

  test('close rejects outstanding calls, releases events and disables the old client', async () => {
    const subject = setup();
    const changed = event('notes.changed', z.string());
    const off = subject.client.subscribe(changed, () => {
      throw new Error('not heard');
    });
    const pending = subject.client.call('GET /v1/notes/list');
    const settled = pending.catch(error => error);
    subject.close();
    subject.close();
    off();
    subject.receive({ kind: 'event', event: changed.name, payload: 'late' });
    subject.receive({ kind: 'response', id: 0, status: 200, body: 'late' });
    expect(await settled).toMatchObject({ code: 'plugin_frame_closed' });
    await expect(subject.client.call('GET /v1/notes/list')).rejects.toMatchObject({ code: 'plugin_frame_closed' });
    subject.client.subscribe(changed, () => undefined)();
    expect(subject.sent.filter(message => message.kind === 'unlisten')).toHaveLength(1);
  });

  test('a failed send rejects the request and rolls back an event listen', async () => {
    let fail = true;
    const sent: ClientMessage[] = [];
    const subject = createPortClient(message => {
      if (fail) throw new Error('port closed');
      sent.push(message);
    });
    await expect(subject.client.call('GET /v1/notes/list')).rejects.toThrow('port closed');
    const changed = event('notes.changed', z.string());
    expect(() => subject.client.subscribe(changed, () => undefined)).toThrow('port closed');
    fail = false;
    subject.client.subscribe(changed, () => undefined)();
    expect(sent).toEqual([
      { kind: 'listen', event: changed.name },
      { kind: 'unlisten', event: changed.name },
    ]);
    subject.close();
  });

  test('forwards only allowed caller headers and the quiet read flag', async () => {
    const subject = setup();
    const headers = {
      'x-fy-request-id': 'example-request',
      'x-fy-agenda-channel': '2' as const,
      range: 'bytes=0-12',
      ignored: 'discard',
    };
    const pending = subject.client.call('GET /v1/notes/list', { headers, quiet: true });
    expect(subject.sent[0]).toMatchObject({
      headers: { 'x-fy-request-id': 'example-request', 'x-fy-agenda-channel': '2', range: 'bytes=0-12' },
      quiet: true,
    });
    expect(subject.sent[0]).not.toHaveProperty('headers.ignored');
    subject.receive({ kind: 'response', id: 0, status: 200, body: null });
    await pending;
    subject.close();
  });

  test('an aborted call never sends; aborting an in-flight call cancels it once and ignores its late answer', async () => {
    const subject = setup();
    const early = new AbortController();
    early.abort(new Error('early'));
    await expect(subject.client.call('GET /v1/notes/list', { signal: early.signal })).rejects.toThrow('early');
    expect(subject.sent).toEqual([]);
    const controller = new AbortController();
    const pending = subject.client.call('GET /v1/notes/list', { signal: controller.signal });
    const settled = pending.catch(error => error);
    controller.abort(new Error('stop'));
    expect(await settled).toMatchObject({ message: 'stop' });
    expect(subject.sent.at(-1)).toEqual({ kind: 'cancel', id: 0 });
    subject.receive({ kind: 'response', id: 0, status: 200, body: null });
    subject.close();
  });
});
