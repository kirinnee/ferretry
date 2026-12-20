import { describe, expect, test } from 'bun:test';
import { DaemonWall, type FetchedPluginPort, type FrameHandlers } from '../../../src/loading/wall.ts';
import type { ToFrame } from '../../../src/loading/wall-wire.ts';

interface Seen {
  readonly sent: {
    pluginId: string;
    method: string;
    path: string;
    query?: unknown;
    body?: unknown;
    signal?: AbortSignal;
    quiet?: boolean;
  }[];
  readonly listening: string[];
  readonly stopped: string[];
}

/** A port standing in for ONE daemon's session: it records every request it is asked to carry. */
function portFor(
  name: string,
  answer: (path: string) => { status: number; body: unknown } = () => ({ status: 200, body: { ok: name } }),
) {
  const seen: Seen = { sent: [], listening: [], stopped: [] };
  const listeners = new Map<string, (event: string, payload: unknown) => void>();
  const port: FetchedPluginPort = {
    request: async (pluginId, request) => {
      seen.sent.push({ pluginId, ...request });
      return answer(request.path);
    },
    listen: (pluginId, listener) => {
      seen.listening.push(pluginId);
      listeners.set(pluginId, listener);
      return () => seen.stopped.push(pluginId);
    },
  };
  return {
    port,
    seen,
    emit: (pluginId: string, event: string, payload: unknown) => listeners.get(pluginId)?.(event, payload),
  };
}

const handlers = (log: string[] = []): FrameHandlers => ({
  onDescribed: described => log.push(`described:${described.title}`),
  onFailed: reason => log.push(`failed:${reason}`),
  onRendered: () => log.push('rendered'),
  onBeat: () => log.push('beat'),
  onError: message => log.push(`error:${message}`),
  onResize: height => log.push(`resize:${height}`),
});

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('a frame gate', () => {
  test('caller headers are filtered by the parent; every read from a frame is quiet', async () => {
    const a = portFor('A');
    const gate = new DaemonWall('d', a.port).open('hello', () => undefined, handlers());
    gate.receive({
      kind: 'request',
      id: 1,
      method: 'GET',
      path: '/v1/hello/time',
      quiet: true,
      headers: { 'x-fy-request-id': 'example-id', 'x-fy-agenda-channel': '2', range: 'bytes=1-2', ignored: 'drop' },
    });
    gate.receive({
      kind: 'request',
      id: 2,
      method: 'GET',
      path: '/v1/hello/time',
      headers: { 'x-fy-agenda-channel': '3', range: 'invalid' },
    });
    await settle();
    expect(a.seen.sent[0]).toMatchObject({
      headers: { 'x-fy-request-id': 'example-id', 'x-fy-agenda-channel': '2', range: 'bytes=1-2' },
      quiet: true,
    });
    expect(a.seen.sent[0]).not.toHaveProperty('headers.ignored');
    expect(a.seen.sent[1]).not.toHaveProperty('headers');
    gate.close();
  });

  test('cancel and frame teardown abort only their own outstanding requests', async () => {
    const signals: AbortSignal[] = [];
    const releases: (() => void)[] = [];
    const port: FetchedPluginPort = {
      request: async (_plugin, input) => {
        signals.push(input.signal as AbortSignal);
        await new Promise<void>(resolve => releases.push(resolve));
        return { status: 200, body: null };
      },
      listen: () => () => undefined,
    };
    const sent: ToFrame[] = [];
    const first = new DaemonWall('a', port).open('hello', message => sent.push(message), handlers());
    const second = new DaemonWall('b', port).open('hello', () => undefined, handlers());
    first.receive({ kind: 'request', id: 1, method: 'GET', path: '/v1/hello/time' });
    second.receive({ kind: 'request', id: 1, method: 'GET', path: '/v1/hello/time' });
    first.receive({ kind: 'cancel', id: 99 });
    expect(signals.map(signal => signal.aborted)).toEqual([false, false]);
    first.receive({ kind: 'cancel', id: 1 });
    expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
    first.close();
    second.close();
    expect(signals.map(signal => signal.aborted)).toEqual([true, true]);
    for (const release of releases) release();
    await settle();
    expect(sent).toEqual([]);
  });

  test("a request under the plugin's own prefix goes to ITS daemon's port and the answer comes back by id", async () => {
    const a = portFor('A');
    const sent: ToFrame[] = [];
    const gate = new DaemonWall('daemon-a', a.port).open('hello', m => sent.push(m), handlers());
    gate.receive({ kind: 'request', id: 7, method: 'GET', path: '/v1/hello/time', query: { x: '1' } });
    await settle();
    expect(a.seen.sent).toEqual([
      {
        pluginId: 'hello',
        method: 'GET',
        path: '/v1/hello/time',
        query: { x: '1' },
        quiet: true,
        signal: expect.any(AbortSignal),
      },
    ]);
    expect(sent).toEqual([{ kind: 'response', id: 7, status: 200, body: { ok: 'A' } }]);
  });

  test("DAEMON A'S FRAME CANNOT REACH DAEMON B: the frame has no way to name another daemon, and every request lands on its own port", async () => {
    const a = portFor('A');
    const b = portFor('B');
    const wallA = new DaemonWall('daemon-a', a.port);
    new DaemonWall('daemon-b', b.port);
    const gate = wallA.open('hello', () => undefined, handlers());
    // Everything a frame can say that mentions a daemon, a host, a session or another plugin.
    for (const message of [
      { kind: 'request', id: 1, method: 'GET', path: '/v1/hello/time' },
      { kind: 'request', id: 2, method: 'GET', path: '/v1/hello/x', query: { daemon: 'daemon-b' } },
      { kind: 'request', id: 3, method: 'POST', path: 'https://daemon-b.example/v1/hello/time', body: {} },
      { kind: 'request', id: 4, method: 'GET', path: '/v1/other/secret' },
      { kind: 'request', id: 5, method: 'GET', path: '/v1/plugins/added/hello/approve' },
      { kind: 'request', id: 6, method: 'GET', path: '/v1/hello/../gate/grants' },
      { kind: 'request', id: 7, method: 'GET', path: '/v1/hello/time', daemon: 'daemon-b' },
      { kind: 'daemon', id: 'daemon-b' },
      { kind: 'session', key: 'device-key' },
    ])
      gate.receive(message);
    await settle();
    expect(b.seen.sent).toEqual([]);
    expect(b.seen.listening).toEqual([]);
    // Only the two well-formed requests under its own prefix reached A (the extra `daemon` field made #7 a non-message).
    expect(a.seen.sent.map(r => r.path)).toEqual(['/v1/hello/time', '/v1/hello/x']);
  });

  test('a refused request is answered with one fixed sentence, never the path', async () => {
    const a = portFor('A');
    const sent: ToFrame[] = [];
    const gate = new DaemonWall('d', a.port).open('hello', m => sent.push(m), handlers());
    gate.receive({ kind: 'request', id: 1, method: 'GET', path: '/v1/other/x' });
    await settle();
    expect(sent).toEqual([
      {
        kind: 'response',
        id: 1,
        status: 0,
        body: { code: 'plugin_request_refused', error: 'This request was not sent.' },
      },
    ]);
    expect(JSON.stringify(sent)).not.toContain('/v1/other');
  });

  test('a body that cannot be sent as JSON, or is too large, is refused; a daemon error is relayed as a code and a fixed sentence', async () => {
    const a = portFor('A');
    const sent: ToFrame[] = [];
    const gate = new DaemonWall('d', a.port).open('hello', m => sent.push(m), handlers());
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    gate.receive({ kind: 'request', id: 1, method: 'POST', path: '/v1/hello/x', body: cyclic });
    gate.receive({ kind: 'request', id: 2, method: 'POST', path: '/v1/hello/x', body: 'x'.repeat(1024 * 1024 + 1) });
    await settle();
    expect(a.seen.sent).toEqual([]);
    expect(sent.map(m => (m as { status: number }).status)).toEqual([0, 0]);

    const failing: FetchedPluginPort = {
      request: async () => {
        throw Object.assign(new Error('secret detail from the daemon'), { status: 403, code: 'step_up_required' });
      },
      listen: () => () => undefined,
    };
    const out: ToFrame[] = [];
    new DaemonWall('d', failing)
      .open('hello', m => out.push(m), handlers())
      .receive({ kind: 'request', id: 9, method: 'GET', path: '/v1/hello/x' });
    await settle();
    expect(out).toEqual([
      {
        kind: 'response',
        id: 9,
        status: 403,
        body: { code: 'step_up_required', error: 'The request did not complete.' },
      },
    ]);
  });

  test('at most 32 requests are in flight at once', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => (release = resolve));
    const port: FetchedPluginPort = {
      request: async () => {
        await held;
        return { status: 200, body: null };
      },
      listen: () => () => undefined,
    };
    const sent: ToFrame[] = [];
    const gate = new DaemonWall('d', port).open('hello', m => sent.push(m), handlers());
    for (let id = 0; id < 33; id += 1) gate.receive({ kind: 'request', id, method: 'GET', path: '/v1/hello/x' });
    await settle();
    expect(sent).toEqual([
      {
        kind: 'response',
        id: 32,
        status: 0,
        body: { code: 'plugin_request_refused', error: 'This request was not sent.' },
      },
    ]);
    release();
    await settle();
    expect(sent.length).toBe(33);
  });

  test("a frame hears only its own plugin's events it asked for; unlisten and close stop the feed", async () => {
    const a = portFor('A');
    const sent: ToFrame[] = [];
    const gate = new DaemonWall('d', a.port).open('hello', m => sent.push(m), handlers());
    gate.receive({ kind: 'listen', event: 'board.changed' }); // not its own: ignored
    gate.receive({ kind: 'listen', event: 'hello.tick' });
    gate.receive({ kind: 'listen', event: 'hello.tick' }); // twice is once
    expect(a.seen.listening).toEqual(['hello']);
    a.emit('hello', 'hello.tick', { n: 1 });
    a.emit('hello', 'hello.other', { n: 2 }); // asked for tick only
    expect(sent).toEqual([{ kind: 'event', event: 'hello.tick', payload: { n: 1 } }]);
    gate.receive({ kind: 'unlisten', event: 'hello.tick' });
    expect(a.seen.stopped).toEqual(['hello']);
    gate.receive({ kind: 'listen', event: 'hello.a' });
    gate.close();
    expect(a.seen.stopped).toEqual(['hello', 'hello']);
    a.emit('hello', 'hello.a', 1);
    expect(sent.length).toBe(1);
  });

  test('no more than 16 events can be listened to', () => {
    const a = portFor('A');
    const gate = new DaemonWall('d', a.port).open('hello', () => undefined, handlers());
    for (let n = 0; n < 20; n += 1) gate.receive({ kind: 'listen', event: `hello.e${n}` });
    const sent: ToFrame[] = [];
    const gate2 = new DaemonWall('d', a.port).open('hello', m => sent.push(m), handlers());
    gate2.receive({ kind: 'listen', event: 'hello.e19' });
    a.emit('hello', 'hello.e19', 1);
    expect(sent.length).toBe(1);
  });

  test('describe, fail, render, beat, error and resize reach the owner; anything else is dropped; a closed gate hears nothing', async () => {
    const log: string[] = [];
    const a = portFor('A');
    const gate = new DaemonWall('d', a.port).open('hello', () => undefined, handlers(log));
    gate.receive({
      kind: 'described',
      described: { title: 'Hello', panels: [{ id: 'main', slot: 'ferret.side', order: 1 }] },
    });
    gate.receive({
      kind: 'described',
      described: { title: 'Hello', panels: [{ id: 'Bad Id', slot: 'ferret.side', order: 1 }] },
    });
    gate.receive({ kind: 'failed', reason: 'boom' });
    gate.receive({ kind: 'rendered' });
    gate.receive({ kind: 'beat' });
    gate.receive({ kind: 'error', message: 'oops' });
    gate.receive({ kind: 'resize', height: 120 });
    gate.receive({ kind: 'resize', height: 'tall' });
    gate.receive('hello');
    gate.receive(null);
    gate.close();
    gate.receive({ kind: 'rendered' });
    expect(log).toEqual(['described:Hello', 'failed:boom', 'rendered', 'beat', 'error:oops', 'resize:120']);
  });
});
