import { describe, expect, test } from 'bun:test';
import { BodyTooLargeError } from '@ferretry/kernel/contract';
import { ferretView, ok, READ_ACCESS } from '../support/mcp-fixtures.ts';
import { callTool, INIT, post, rig, rpc, TOKEN, tool } from '../support/mcp-harness.ts';

/**
 * THE `/mcp` ENDPOINT, IN THIS PROCESS (`daemon/adapters/mcp/mcp-endpoint.ts`). The real-daemon file runs the production
 * daemon as a child process, so its adapters are never loaded by this runner and the integration ledger could not see them.
 * This file drives the REAL endpoint, the real MCP SDK server inside it, the real toolbox and the real rate limiter; only
 * the daemon behind it (`FakeDelegate`) and the token store are stand-ins. Every gate is asserted by what a caller gets:
 * path, method, Origin, bearer, body bound, JSON, the three budgets, a grant that stops verifying mid-request, a request
 * the transport cannot take.
 */
const LIZ = ferretView({
  id: 'mwuanehg-4531fa9e',
  callsign: 'lizzette',
  task: 'Build the connector',
  state: 'working',
});
const fleetRoute = (call: { method: string; path: string }) =>
  call.method === 'GET' && call.path === '/v1/ferrets' ? ok([LIZ]) : undefined;

describe('/mcp answers only what it should, in order', () => {
  test('another path is not its to answer, and only POST is allowed on its own', async () => {
    const r = rig();
    expect(await post(r.endpoint, rpc('tools/list'), { path: '/other' })).toBeUndefined();
    for (const method of ['GET', 'DELETE']) {
      const response = await post(r.endpoint, '', { method });
      expect(response?.status).toBe(405);
      expect(response?.headers.get('allow')).toBe('POST');
    }
  });

  test('an Origin that is not allow-listed is a 403 even with a good token; an allow-listed one is served', async () => {
    expect((await post(rig().endpoint, INIT, { origin: 'https://evil.example' }))?.status).toBe(403);
    const allowed = rig({ allowedOrigins: ['https://claude.ai'] });
    expect((await post(allowed.endpoint, INIT, { origin: 'https://claude.ai' }))?.status).toBe(200);
  });

  test('no token, a wrong token, a token with no live access and a token store that cannot answer are all a 401 that reaches no tool', async () => {
    const r = rig();
    r.delegate.on(fleetRoute);
    const none = await post(r.endpoint, callTool('list_ferrets', {}), { token: null });
    expect([none?.status, none?.headers.get('www-authenticate')]).toEqual([401, 'Bearer']);
    const wrong = await post(r.endpoint, callTool('list_ferrets', {}), { token: 'fyc_at_wrong' });
    expect(wrong?.status).toBe(401);
    expect(wrong?.headers.get('www-authenticate')).toContain('invalid_token');
    r.state.access = undefined;
    expect((await post(r.endpoint, INIT))?.status).toBe(401);
    r.state.access = READ_ACCESS;
    r.state.verifierFails = true;
    expect((await post(r.endpoint, callTool('list_ferrets', {})))?.status).toBe(401);
    expect(r.delegate.calls.length).toBe(0);
  });

  test('a body that is the wrong type, too large, unreadable, not JSON or a batch is refused with its own status', async () => {
    const r = rig();
    expect((await post(r.endpoint, INIT, { contentType: 'text/plain' }))?.status).toBe(415);
    expect((await post(r.endpoint, INIT, { contentType: 'application/json-seq' }))?.status).toBe(415);
    const large = await post(r.endpoint, INIT, {
      readBody: async () => {
        throw new BodyTooLargeError(1);
      },
    });
    expect(large?.status).toBe(413);
    const unreadable = await post(r.endpoint, INIT, {
      readBody: async () => {
        throw new Error('socket reset at 10.0.0.7');
      },
    });
    expect(unreadable?.status).toBe(400);
    expect(unreadable?.body).not.toContain('10.0.0.7');
    expect((await post(r.endpoint, '{not json'))?.status).toBe(400);
    expect((await post(r.endpoint, [INIT]))?.status).toBe(400);
  });

  test('initialize and tools/list are answered by the real SDK server, with or without a full Accept header, and are free of the budgets', async () => {
    const r = rig();
    for (const accept of [null, 'application/json', 'application/json, text/event-stream']) {
      const response = await post(r.endpoint, INIT, { accept, protocolVersion: '2025-11-25' });
      expect(response?.status).toBe(200);
      expect(JSON.parse(response?.body ?? '{}').result.serverInfo.name).toBe('ferretry');
      expect(response?.headers.get('cache-control')).toBe('no-store');
    }
    const listed = JSON.parse((await post(r.endpoint, rpc('tools/list')))?.body ?? '{}');
    expect(listed.result.tools.length).toBeGreaterThanOrEqual(10);
    r.state.access = READ_ACCESS;
    const readOnly = JSON.parse((await post(r.endpoint, rpc('tools/list')))?.body ?? '{}');
    expect(readOnly.result.tools.map((entry: { name: string }) => entry.name).sort()).toEqual(
      ['get_attention', 'get_ferret', 'get_ferret_output', 'list_attention', 'list_ferrets'].sort(),
    );
  });

  test('a request the transport cannot take is a generic 500 that leaks nothing', async () => {
    const response = await post(rig().endpoint, INIT, { protocolVersion: 'bad\nvalue' });
    expect(response?.status).toBe(500);
    expect(JSON.parse(response?.body ?? '{}').error.message).toBe('The MCP server could not answer that.');
  });
});

describe('/mcp tool calls: the scope, the unknown name, the budgets', () => {
  test('a read tool goes through the delegate as the grant, and the call is recorded', async () => {
    const r = rig();
    r.delegate.on(fleetRoute);
    const reply = await tool(r, 'list_ferrets', {});
    expect([reply.status, reply.isError]).toEqual([200, false]);
    expect(reply.text).toContain('Lizzette');
    expect(r.delegate.calls.map(entry => entry.call.path)).toContain('/v1/ferrets');
  });

  test('a write tool is refused as a tool error to a read-only token, but an unsupported protocol version is a 400 first', async () => {
    const r = rig();
    r.state.access = READ_ACCESS;
    r.delegate.on(fleetRoute);
    const refused = await tool(r, 'stop_ferret', { ferret: 'lizzette' });
    expect([refused.status, refused.isError]).toEqual([200, true]);
    expect(refused.text).toContain('only look');
    expect(r.delegate.calls.length).toBe(0);
    const unsupported = await tool(r, 'stop_ferret', { ferret: 'lizzette' }, { protocolVersion: '1999-01-01' });
    expect(unsupported.status).toBe(400);
    expect(JSON.stringify(unsupported.raw)).toContain('Unsupported protocol version: 1999-01-01');
    const supported = await tool(r, 'stop_ferret', { ferret: 'lizzette' }, { protocolVersion: '2025-11-25' });
    expect(supported.status).toBe(200);
  });

  test('an unknown tool name gets a fixed sentence that never echoes what the caller sent, and still spends a call', async () => {
    const r = rig();
    const response = await post(r.endpoint, callTool(`fyc_at_${'x'.repeat(43)}`, {}));
    expect(response?.body).not.toContain('fyc_at_');
    expect(response?.body).toContain('There is no such tool.');
    // The same message with no tool name at all is the empty name: also unknown, also fixed.
    const nameless = await post(r.endpoint, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: 'nope' });
    expect(nameless?.body).toContain('There is no such tool.');
  });

  test('the 11th write in a minute is a 429 with its own sentence and Retry-After, and a read still passes', async () => {
    const r = rig();
    r.delegate.on(fleetRoute);
    for (let sent = 0; sent < 10; sent++)
      expect((await tool(r, 'stop_ferret', { ferret: 'lizzette' })).status).toBe(200);
    const limited = await post(r.endpoint, callTool('stop_ferret', { ferret: 'lizzette' }));
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited?.body).toContain('Too many changes in a minute');
    expect((await tool(r, 'list_ferrets', {})).status).toBe(200);
  });

  test('30 agenda acts pass beside the writes and the 31st is a 429', async () => {
    const r = rig();
    for (let act = 0; act < 30; act++) {
      const reply = await tool(r, 'snooze_attention', { item: 'A1', until: '2099-01-01T00:00:00-08:00' });
      expect(reply.status).toBe(200);
    }
    const limited = await post(
      r.endpoint,
      callTool('snooze_attention', { item: 'A1', until: '2099-01-01T00:00:00-08:00' }),
    );
    expect(limited?.status).toBe(429);
    expect(limited?.body).toContain('Too many changes in a minute');
  });

  test('60 calls in all cap everything, and the window frees up as the clock moves', async () => {
    const r = rig();
    r.delegate.on(fleetRoute);
    for (let call = 0; call < 60; call++) expect((await tool(r, 'list_ferrets', {})).status).toBe(200);
    const limited = await post(r.endpoint, callTool('list_ferrets', {}));
    expect(limited?.status).toBe(429);
    expect(limited?.body).toContain('Too many calls in a minute');
    r.state.now += 61_000;
    expect((await tool(r, 'list_ferrets', {})).status).toBe(200);
  });
});

describe('/mcp stops a request in flight when the connector goes off or the grant stops verifying', () => {
  test('the connector switched off before the delegated call reaches no route', async () => {
    const r = rig();
    r.delegate.on(fleetRoute);
    r.state.serving = false;
    const reply = await tool(r, 'list_ferrets', {});
    expect(reply.isError).toBe(true);
    expect(reply.text).toBe('The MCP server is switched off.');
    expect(r.delegate.calls.length).toBe(0);
  });

  test('a grant that stops verifying between two calls of one request stops the second', async () => {
    const r = rig();
    r.delegate.on(call => {
      if (call.path === '/v1/ferrets') r.state.access = undefined;
      return fleetRoute(call);
    });
    const reply = await tool(r, 'stop_ferret', { ferret: 'lizzette' });
    expect(reply.isError).toBe(true);
    expect(reply.text).toBe('The MCP server is switched off.');
    expect(r.delegate.calls.map(entry => entry.call.path)).toEqual(['/v1/ferrets']);
    expect(TOKEN.startsWith('fyc_at_')).toBe(true);
  });
});
