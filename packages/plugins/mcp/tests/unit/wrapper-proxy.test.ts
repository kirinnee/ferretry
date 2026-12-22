import { describe, expect, test } from 'bun:test';
import { mcpWrapperUrl, type McpWrapperRenewReason } from '../../contract/index.ts';
import {
  WRAPPER_MAX_BODY_BYTES,
  WRAPPER_MIN_AHEAD_MS,
  WRAPPER_RENEW_WAIT_MS,
  WRAPPER_UPSTREAM_TIMEOUT_MS,
  WrapperProxy,
} from '../../daemon/lib/wrapper/proxy.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import { FakeClock, settle } from '../support/wrapper-fakes.ts';

/** Fake values only, made at run time: no real token or credential exists in this file. */
const CREDENTIAL = 'c'.repeat(43);
const OTHER = 'd'.repeat(43);
const UPSTREAM = 'https://mcp.example.test/mcp';
const tokenOf = (n: number): string => `fake-token-${n}-${'x'.repeat(8)}`;
const address = (credential = CREDENTIAL): string => mcpWrapperUrl('127.0.0.1', 41_000, credential);

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
  readonly redirect: string;
}

function rig(answer: (seen: Seen, call: number) => Response | Promise<Response> = () => new Response('ok')) {
  const clock = new FakeClock();
  const seen: Seen[] = [];
  const asked: McpWrapperRenewReason[] = [];
  const proxy = new WrapperProxy({
    upstream: UPSTREAM,
    clock,
    ask: reason => asked.push(reason),
    send: async request => {
      seen.push({
        url: request.url,
        method: request.method,
        headers: request.headers,
        body: await request.text(),
        redirect: request.redirect,
      });
      return await answer(seen[seen.length - 1] as Seen, seen.length);
    },
  });
  proxy.grant(credentialDigest(CREDENTIAL));
  return { proxy, clock, seen, asked };
}

const post = (body = '{"jsonrpc":"2.0"}', url = address(), headers: Record<string, string> = {}): Request =>
  new Request(url, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });

describe('the wrapper adds the server’s token to every call', () => {
  test('each call carries Authorization: Bearer <token>, and the body and MCP headers cross unchanged', async () => {
    const { proxy, seen } = rig();
    proxy.setToken(tokenOf(1));
    const first = await proxy.handle(
      post('{"a":1}', address(), { 'mcp-session-id': 's1', accept: 'text/event-stream' }),
    );
    expect(first.status).toBe(200);
    expect(await first.text()).toBe('ok');
    await proxy.handle(post('{"b":2}'));
    expect(seen.map(call => call.headers.get('authorization'))).toEqual([
      `Bearer ${tokenOf(1)}`,
      `Bearer ${tokenOf(1)}`,
    ]);
    expect(seen.map(call => call.body)).toEqual(['{"a":1}', '{"b":2}']);
    expect(seen[0]?.headers.get('mcp-session-id')).toBe('s1');
    expect(seen[0]?.url).toBe(UPSTREAM);
    expect(seen[0]?.redirect).toBe('manual');
  });

  test('a new token is used by the very next call', async () => {
    const { proxy, seen } = rig();
    proxy.setToken(tokenOf(1));
    await proxy.handle(post());
    proxy.setToken(tokenOf(2));
    await proxy.handle(post());
    expect(seen.map(call => call.headers.get('authorization'))).toEqual([
      `Bearer ${tokenOf(1)}`,
      `Bearer ${tokenOf(2)}`,
    ]);
  });

  test('a ferret cannot choose its own Authorization, and learns nothing of the token from the answer', async () => {
    const { proxy, seen } = rig(
      () => new Response('ok', { headers: { 'set-cookie': 'a=b', 'www-authenticate': 'Bearer', 'x-mcp': 'kept' } }),
    );
    proxy.setToken(tokenOf(1));
    const answer = await proxy.handle(
      post('{}', address(), { authorization: 'Bearer from-the-ferret', cookie: 'c=1' }),
    );
    expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${tokenOf(1)}`);
    expect(seen[0]?.headers.get('cookie')).toBeNull();
    expect(answer.headers.get('set-cookie')).toBeNull();
    expect(answer.headers.get('www-authenticate')).toBeNull();
    expect(answer.headers.get('x-mcp')).toBe('kept');
  });

  test('GET and DELETE are sent with no body; another method is refused', async () => {
    const { proxy, seen } = rig();
    proxy.setToken(tokenOf(1));
    expect((await proxy.handle(new Request(address()))).status).toBe(200);
    expect((await proxy.handle(new Request(address(), { method: 'DELETE' }))).status).toBe(200);
    expect(seen.map(call => [call.method, call.body])).toEqual([
      ['GET', ''],
      ['DELETE', ''],
    ]);
    expect((await proxy.handle(new Request(address(), { method: 'PUT', body: 'x' }))).status).toBe(405);
  });
});

describe('who may call', () => {
  test('only an address with a credential the daemon granted, and a revoked one stops at once', async () => {
    const { proxy, seen } = rig();
    proxy.setToken(tokenOf(1));
    expect((await proxy.handle(post('{}', address(OTHER)))).status).toBe(401);
    expect((await proxy.handle(post('{}', 'http://127.0.0.1:41000/mcp'))).status).toBe(401);
    expect((await proxy.handle(post('{}', 'http://127.0.0.1:41000/w/short'))).status).toBe(401);
    expect(seen).toHaveLength(0);
    proxy.grant(credentialDigest(OTHER));
    expect((await proxy.handle(post('{}', address(OTHER)))).status).toBe(200);
    proxy.revoke(credentialDigest(OTHER));
    expect((await proxy.handle(post('{}', address(OTHER)))).status).toBe(401);
    expect((await proxy.handle(post())).status).toBe(200);
  });

  test('a call too large is refused before it is read or sent', async () => {
    const { proxy, seen } = rig();
    proxy.setToken(tokenOf(1));
    const declared = new Request(address(), {
      method: 'POST',
      body: '{}',
      headers: { 'content-length': String(WRAPPER_MAX_BODY_BYTES + 1) },
    });
    expect((await proxy.handle(declared)).status).toBe(413);
    expect((await proxy.handle(post('x'.repeat(WRAPPER_MAX_BODY_BYTES + 1)))).status).toBe(413);
    expect(seen).toHaveLength(0);
  });
});

describe('a 401 renews once', () => {
  test('asks the daemon, retries with the new token, and answers with what the retry got', async () => {
    const { proxy, seen, asked } = rig((_, count) =>
      count === 1 ? new Response('no', { status: 401 }) : new Response('yes'),
    );
    proxy.setToken(tokenOf(1));
    const pending = proxy.handle(post('{"retry":true}'));
    await settle();
    expect(asked).toEqual(['unauthorized']);
    proxy.setToken(tokenOf(2));
    const answer = await pending;
    expect(await answer.text()).toBe('yes');
    expect(seen.map(call => call.headers.get('authorization'))).toEqual([
      `Bearer ${tokenOf(1)}`,
      `Bearer ${tokenOf(2)}`,
    ]);
    expect(seen.map(call => call.body)).toEqual(['{"retry":true}', '{"retry":true}']);
  });

  test('a second 401 is the ferret’s answer, in plain words, and nothing is retried a third time', async () => {
    const { proxy, seen } = rig(() => new Response('no', { status: 401, headers: { 'www-authenticate': 'Bearer' } }));
    proxy.setToken(tokenOf(1));
    const pending = proxy.handle(post());
    await settle();
    proxy.setToken(tokenOf(2));
    const answer = await pending;
    expect(answer.status).toBe(503);
    expect(answer.headers.get('www-authenticate')).toBeNull();
    expect(await answer.text()).toContain('Sign in to it again in Ferretry');
    expect(seen).toHaveLength(2);
  });

  test('the daemon giving back the same token does not retry with it', async () => {
    const { proxy, seen } = rig(() => new Response('no', { status: 401 }));
    proxy.setToken(tokenOf(1));
    const pending = proxy.handle(post());
    await settle();
    proxy.setToken(tokenOf(1));
    expect((await pending).status).toBe(503);
    expect(seen).toHaveLength(1);
  });

  test('no answer from the daemon: the wait runs out and the ferret is told to sign in again', async () => {
    const { proxy, clock, seen } = rig(() => new Response('no', { status: 401 }));
    proxy.setToken(tokenOf(1));
    const pending = proxy.handle(post());
    await settle();
    await clock.advance(WRAPPER_RENEW_WAIT_MS);
    // The token is unchanged, so it was not retried.
    expect((await pending).status).toBe(503);
    expect(seen).toHaveLength(1);
  });

  test('a sign-in that cannot be renewed answers its own sentence, and so does every later call', async () => {
    const { proxy, seen } = rig(() => new Response('no', { status: 401 }));
    proxy.setToken(tokenOf(1));
    const pending = proxy.handle(post());
    await settle();
    proxy.unavailable('Sign in to Linear again.');
    const answer = await pending;
    expect(answer.status).toBe(503);
    expect(await answer.text()).toContain('Sign in to Linear again.');
    expect((await proxy.handle(post())).status).toBe(503);
    expect(seen).toHaveLength(1);
  });

  test('two calls that meet a 401 together ask the daemon once', async () => {
    const { proxy, asked } = rig((_, count) =>
      count <= 2 ? new Response('no', { status: 401 }) : new Response('yes'),
    );
    proxy.setToken(tokenOf(1));
    const both = Promise.all([proxy.handle(post()), proxy.handle(post())]);
    await settle();
    expect(asked).toEqual(['unauthorized']);
    proxy.setToken(tokenOf(2));
    expect((await both).map(answer => answer.status)).toEqual([200, 200]);
  });
});

describe('a call before any token', () => {
  test('waits for the daemon’s token, which arrives a moment after the wrapper is up', async () => {
    const { proxy, seen, asked } = rig();
    const pending = proxy.handle(post());
    await settle();
    expect(asked).toEqual(['ahead']);
    proxy.setToken(tokenOf(1));
    expect((await pending).status).toBe(200);
    expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${tokenOf(1)}`);
  });

  test('and is told to sign in when none comes', async () => {
    const { proxy, clock, seen } = rig();
    const pending = proxy.handle(post());
    await settle();
    await clock.advance(WRAPPER_RENEW_WAIT_MS);
    expect((await pending).status).toBe(503);
    expect(seen).toHaveLength(0);
  });
});

describe('the wrapper asks for a new token ahead of its expiry', () => {
  test('at 80% of what is left, so it is renewed before it can expire', async () => {
    const { proxy, clock, asked } = rig();
    const lifetime = 3_600_000;
    proxy.setToken(tokenOf(1), clock.nowMs() + lifetime);
    await clock.advance(lifetime * 0.8 - 1);
    expect(asked).toEqual([]);
    await clock.advance(1);
    expect(asked).toEqual(['ahead']);
    // It asked ahead: the token was still good for a fifth of its life.
    expect(clock.nowMs()).toBeLessThan(1_000_000 + lifetime);
  });

  test('the renewed token sets the next request, and the old timer is gone', async () => {
    const { proxy, clock, asked } = rig();
    proxy.setToken(tokenOf(1), clock.nowMs() + 1_000_000);
    await clock.advance(800_000);
    proxy.setToken(tokenOf(2), clock.nowMs() + 1_000_000);
    expect(clock.pending()).toBe(1);
    await clock.advance(799_999);
    expect(asked).toEqual(['ahead']);
    await clock.advance(1);
    expect(asked).toEqual(['ahead', 'ahead']);
  });

  test('never sooner than the floor, so a provider that hands the same expiry back is not asked in a loop', async () => {
    const { proxy, clock, asked } = rig();
    proxy.setToken(tokenOf(1), clock.nowMs() + 1_000);
    await clock.advance(WRAPPER_MIN_AHEAD_MS - 1);
    expect(asked).toEqual([]);
    await clock.advance(1);
    expect(asked).toEqual(['ahead']);
  });

  test('a token with no expiry schedules nothing, and a refusal cancels what was scheduled', async () => {
    const { proxy, clock, asked } = rig();
    proxy.setToken(tokenOf(1));
    expect(clock.pending()).toBe(0);
    proxy.setToken(tokenOf(1), clock.nowMs() + 1_000_000);
    proxy.unavailable('Sign in again.');
    expect(clock.pending()).toBe(0);
    await clock.advance(2_000_000);
    expect(asked).toEqual([]);
  });
});

describe('the server', () => {
  test('a redirect is never followed with the token, and is not passed on', async () => {
    const { proxy } = rig(
      () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/' } }),
    );
    proxy.setToken(tokenOf(1));
    const answer = await proxy.handle(post());
    expect(answer.status).toBe(502);
    expect(answer.headers.get('location')).toBeNull();
  });

  test('one that cannot be reached is a 502 in words, with nothing of the error', async () => {
    const clock = new FakeClock();
    const proxy = new WrapperProxy({
      upstream: UPSTREAM,
      clock,
      ask: () => undefined,
      send: async () => {
        throw new Error(`connect failed with ${tokenOf(9)}`);
      },
    });
    proxy.grant(credentialDigest(CREDENTIAL));
    proxy.setToken(tokenOf(1));
    const answer = await proxy.handle(post());
    expect(answer.status).toBe(502);
    expect(await answer.text()).not.toContain('fake-token');
    // The timer that bounds the server's answer is cleared when the call ends.
    expect(clock.pending()).toBe(0);
  });

  test('one that never answers is cut off after its time, and a ferret that hangs up cancels the call', async () => {
    const clock = new FakeClock();
    const aborted: string[] = [];
    const proxy = new WrapperProxy({
      upstream: UPSTREAM,
      clock,
      ask: () => undefined,
      send: request =>
        new Promise<Response>((_, reject) => {
          request.signal.addEventListener('abort', () => {
            aborted.push('aborted');
            reject(new Error('aborted'));
          });
        }),
    });
    proxy.grant(credentialDigest(CREDENTIAL));
    proxy.setToken(tokenOf(1));
    const slow = proxy.handle(post());
    await settle();
    await clock.advance(WRAPPER_UPSTREAM_TIMEOUT_MS);
    expect((await slow).status).toBe(502);
    const hangup = new AbortController();
    const gone = proxy.handle(new Request(address(), { method: 'POST', body: '{}', signal: hangup.signal }));
    await settle();
    hangup.abort();
    expect((await gone).status).toBe(502);
    expect(aborted).toEqual(['aborted', 'aborted']);
  });

  test('a streamed answer reaches the ferret as it is sent', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: one\n\n'));
        controller.enqueue(new TextEncoder().encode('data: two\n\n'));
        controller.close();
      },
    });
    const { proxy } = rig(() => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }));
    proxy.setToken(tokenOf(1));
    const answer = await proxy.handle(new Request(address()));
    expect(answer.headers.get('content-type')).toBe('text/event-stream');
    expect(await answer.text()).toBe('data: one\n\ndata: two\n\n');
  });
});
