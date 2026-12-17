import { describe, expect, test } from 'bun:test';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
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

describe('fetchedPort', () => {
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
