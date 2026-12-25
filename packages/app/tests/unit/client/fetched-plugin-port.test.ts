import { describe, expect, jest, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import type { PasskeyHandler, PromptOrigin } from '../../../src/passkey/passkey.ts';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { CORE, FakeTransport, inventoryOf, json } from './fixtures.ts';

/** A daemon that serves the bootstrap, a list, a client half and an added plugin's own routes. */
function daemon(answers: Record<string, () => ReturnType<typeof json>> = {}) {
  const transport = new FakeTransport((request: TransportRequest) => {
    const key = `${request.method} ${request.path}`;
    if (request.path === '/v1/plugins') return json(inventoryOf(CORE));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    return answers[key]?.() ?? json({ error: 'No such thing.', code: 'not_found' }, 404);
  });
  const client = new DaemonClient({ transport, surfaces: CORE });
  return { transport, client };
}

describe('the plugin list and client-half reads', () => {
  test('the list is read from /v1/plugins/list and a refusal rejects', async () => {
    const { client } = daemon({ 'GET /v1/plugins/list': () => json({ entries: [] }) });
    expect(await client.readPluginList()).toEqual({ entries: [] });
    const refused = daemon({ 'GET /v1/plugins/list': () => json({ error: 'no', code: 'x' }, 403) });
    await expect(refused.client.readPluginList()).rejects.toMatchObject({ status: 403 });
  });

  test('a client half comes back as bytes whether the daemon sent text or bytes; a 404 is undefined', async () => {
    const url = `/v1/plugins/hello/client/${'a'.repeat(64)}.js`;
    const text = daemon({ [`GET ${url}`]: () => json('export default 1') });
    expect(new TextDecoder().decode(await text.client.readClientHalf(url))).toBe('export default 1');
    const bytes = daemon({ [`GET ${url}`]: () => json(new Uint8Array([1, 2, 3])) });
    expect(await bytes.client.readClientHalf(url)).toEqual(new Uint8Array([1, 2, 3]));
    expect(await daemon().client.readClientHalf(url)).toBeUndefined();
    expect(await daemon({ [`GET ${url}`]: () => json({ not: 'js' }) }).client.readClientHalf(url)).toBeUndefined();
  });
});

describe('what is heavy goes after the first answers', () => {
  test('it waits for a request sent in this turn of the page, answered or refused', async () => {
    for (const end of ['answered', 'refused'] as const) {
      let answer!: () => void;
      const transport = new FakeTransport(
        async () =>
          await new Promise((resolve, reject) => {
            answer = () => (end === 'answered' ? resolve(json({ entries: [] })) : reject(new Error('invented loss')));
          }),
      );
      const client = new DaemonClient({ transport, surfaces: CORE });
      let over = false;
      const waited = client.firstAnswers().then(() => {
        over = true;
      });
      const first = client.readPluginList().catch(() => undefined);
      await Bun.sleep(20);
      expect(over).toBe(false);
      answer();
      await first;
      await waited;
      expect(over).toBe(true);
    }
  });

  test('with nothing on its way it ends at once, and one answer that never comes holds it no longer than the link explains', async () => {
    const idle = daemon();
    await idle.client.firstAnswers();
    const stuck = new DaemonClient({
      transport: new FakeTransport(async () => await new Promise(() => undefined)),
      surfaces: CORE,
    });
    const turns = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    jest.useFakeTimers();
    try {
      void stuck.readPluginList();
      let over = false;
      const waited = stuck.firstAnswers().then(() => {
        over = true;
      });
      jest.advanceTimersByTime(1);
      await turns();
      jest.advanceTimersByTime(490);
      await turns();
      expect(over).toBe(false);
      jest.advanceTimersByTime(20);
      await waited;
      expect(over).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('fetchedPort', () => {
  test('caller headers stay on the closed SDK list, and the caller signal reaches the transport', async () => {
    const { transport, client } = daemon({ 'GET /v1/hello/time': () => json({ now: 'x' }) });
    await client.start();
    client.setFetched(['hello']);
    const controller = new AbortController();
    const headers = {
      'x-fy-request-id': 'example-request',
      'x-fy-agenda-channel': '2' as const,
      range: 'bytes=0-20',
      ignored: 'discard',
    };
    await client.fetchedPort().request('hello', {
      method: 'GET',
      path: '/v1/hello/time',
      signal: controller.signal,
      headers,
    });
    const sent = transport.requests.find(request => request.path === '/v1/hello/time');
    expect(sent?.signal).toBe(controller.signal);
    expect(sent?.headers).toEqual({
      'x-fy-request-id': 'example-request',
      'x-fy-agenda-channel': '2',
      range: 'bytes=0-20',
    });
    client.stop();
  });

  test('a caller can abort before the bootstrap answers without sending its request', async () => {
    const { transport, client } = daemon();
    client.setFetched(['hello']);
    const controller = new AbortController();
    const pending = client
      .fetchedPort()
      .request('hello', { method: 'GET', path: '/v1/hello/time', signal: controller.signal })
      .catch(error => error);
    controller.abort(new Error('screen closed'));
    expect(await pending).toMatchObject({ message: 'screen closed' });
    expect(transport.requests).toEqual([]);
    client.stop();
  });

  test('a request is sent only for a plugin the loader marked running, and only under its own prefix', async () => {
    const { transport, client } = daemon({ 'GET /v1/hello/time': () => json({ now: 'x' }) });
    await client.start();
    const port = client.fetchedPort();
    const refused = { method: 'GET', path: '/v1/hello/time' };
    // Not marked running: refused without sending.
    await expect(port.request('hello', refused)).rejects.toMatchObject({ code: 'plugin_paused' });
    client.setFetched(['hello']);
    expect(await port.request('hello', refused)).toEqual({ status: 200, body: { now: 'x' } });
    const sentBefore = transport.requests.length;
    // Under another plugin's prefix, or another method: refused without sending.
    await expect(port.request('hello', { method: 'GET', path: '/v1/gate/grants' })).rejects.toMatchObject({
      code: 'plugin_paused',
    });
    await expect(port.request('hello', { method: 'TRACE', path: '/v1/hello/time' })).rejects.toMatchObject({
      code: 'plugin_paused',
    });
    await expect(port.request('other', refused)).rejects.toMatchObject({ code: 'plugin_paused' });
    expect(transport.requests.length).toBe(sentBefore);
    // A list that no longer runs it stops it.
    client.setFetched([]);
    await expect(port.request('hello', refused)).rejects.toMatchObject({ code: 'plugin_paused' });
  });

  test('query and body are carried; a request made before the bootstrap read waits for it', async () => {
    const { transport, client } = daemon({ 'POST /v1/hello/say': () => json({ ok: true }) });
    client.setFetched(['hello']);
    const early = client
      .fetchedPort()
      .request('hello', { method: 'POST', path: '/v1/hello/say', query: { a: 'b' }, body: { t: 1 } });
    await Promise.resolve();
    expect(transport.requests).toHaveLength(0);
    await client.start();
    expect((await early).status).toBe(200);
    const sent = transport.requests.find(r => r.path === '/v1/hello/say');
    expect(sent).toMatchObject({ method: 'POST', query: { a: 'b' }, body: { t: 1 } });
  });

  test('a stopped client sends nothing', async () => {
    const { transport, client } = daemon();
    await client.start();
    client.setFetched(['hello']);
    client.stop();
    const before = transport.requests.length;
    await expect(client.fetchedPort().request('hello', { method: 'GET', path: '/v1/hello/x' })).rejects.toMatchObject({
      code: 'plugin_paused',
    });
    expect(transport.requests.length).toBe(before);
  });

  test('events of a running added plugin reach its listeners; others, and a plugin not running, are not heard', async () => {
    const { transport, client } = daemon();
    await client.start();
    const heard: [string, unknown][] = [];
    const stop = client.fetchedPort().listen('hello', (event, payload) => heard.push([event, payload]));
    expect(transport.eventStreams).toBe(1);
    client.setFetched(['hello']);
    transport.emit({ name: 'hello.tick', payload: { n: 1 } });
    transport.emit({ name: 'board.changed', payload: { n: 2 } });
    expect(heard).toEqual([['hello.tick', { n: 1 }]]);
    client.setFetched([]);
    transport.emit({ name: 'hello.tick', payload: { n: 3 } });
    expect(heard).toHaveLength(1);
    stop();
  });
});

describe('fetchedPort and the passkey prompt', () => {
  const STEP_UP = json({ error: 'Confirm with a passkey.', code: 'grant_step_up_required' }, 403);
  const DAEMON_RECORD = {
    daemon: 'd1',
    machine: 'laptop',
    deviceId: 'device-1',
    address: 'http://127.0.0.1:40245',
    carriers: [],
    pairedAt: 1,
    lastSelectedAt: 1,
  };

  /** A daemon whose added plugin's write is refused for want of a step-up until it is sent again after one. */
  function guarded(personActing: boolean) {
    const asked: PromptOrigin[] = [];
    let refusals = 1;
    const handler: PasskeyHandler = {
      need: refusal => (refusal.status === 403 ? { kind: 'step-up', act: 'change it' } : undefined),
      confirm: async (_daemon, _need, origin) => {
        asked.push(origin);
        return true;
      },
      ask: async () => false,
      focus: () => {},
      locked: () => [],
      subscribe: () => () => {},
    };
    const transport = new FakeTransport((request: TransportRequest) => {
      if (request.path === '/v1/plugins') return json(inventoryOf(CORE));
      if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
      if (refusals > 0) {
        refusals -= 1;
        return STEP_UP;
      }
      return json({ ok: true });
    });
    const client = new DaemonClient({
      transport,
      surfaces: CORE,
      passkey: { daemon: DAEMON_RECORD, handler },
      personActing: () => personActing,
    });
    client.setFetched(['hello']);
    return { asked, client };
  }

  test('a write from a frame asks as the person own act only while a person is acting', async () => {
    const acting = guarded(true);
    await acting.client.start();
    const sent = await acting.client.fetchedPort().request('hello', { method: 'POST', path: '/v1/hello/say' });
    expect(sent.status).toBe(200);
    expect(acting.asked).toEqual(['explicit']);
  });

  test('a write from a frame nobody caused opens no prompt: its refusal is its answer', async () => {
    const hidden = guarded(false);
    await hidden.client.start();
    const sent = await hidden.client.fetchedPort().request('hello', { method: 'POST', path: '/v1/hello/say' });
    expect(sent.status).toBe(403);
    expect(hidden.asked).toEqual([]);
  });

  test('a read from a frame is background, acting or not', async () => {
    const acting = guarded(true);
    await acting.client.start();
    const sent = await acting.client.fetchedPort().request('hello', { method: 'GET', path: '/v1/hello/time' });
    expect(sent.status).toBe(200);
    expect(acting.asked).toEqual(['background']);
  });

  test('a quiet read never opens a step-up even while the person is acting', async () => {
    const acting = guarded(true);
    await acting.client.start();
    const sent = await acting.client
      .fetchedPort()
      .request('hello', { method: 'GET', path: '/v1/hello/time', quiet: true });
    expect(sent.status).toBe(403);
    expect(acting.asked).toEqual([]);
    acting.client.stop();
  });
});
