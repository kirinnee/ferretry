// The HTTP adapter against a REAL server on a loopback port (`:0`): real sockets, real chunking, real aborts.
// The sleep between retries is injected where a test would otherwise wait; the real sleep is exercised with a 1 ms Retry-After.
import { afterAll, describe, expect, test } from 'bun:test';
import { createProvider } from '../../../agent/providers/index.ts';
import { ProviderError, type ModelEvent, type ModelRequest, type ProviderPlan } from '../../../contract/index.ts';

const KEY = 'sk-INTEGRATION-SECRET';
const chunk = (text: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`;
const finish = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`;

const seen: { auth: string | null; body: unknown }[] = [];
const hitByRedirect: { auth: string | null; apiKey: string | null }[] = [];

// A second origin that records anything that reaches it: a redirect must never bring the key here.
const elsewhere = Bun.serve({
  port: 0,
  fetch(req) {
    hitByRedirect.push({ auth: req.headers.get('authorization'), apiKey: req.headers.get('x-api-key') });
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  },
});
let calls = 0;
const tries: Record<string, number> = {};
const bodies: Record<string, string[]> = {};
const nth = (key: string): number => (tries[key] = (tries[key] ?? 0) + 1);
const sse = (text: string, init: ResponseInit = {}) =>
  new Response(text, { ...init, headers: { 'content-type': 'text/event-stream' } });
let release: (() => void) | undefined;
let closedByClient: Promise<void> = Promise.resolve();

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/ok/chat/completions') {
      seen.push({ auth: req.headers.get('authorization'), body: await req.json() });
      const enc = new TextEncoder();
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(c) {
            const wire = chunk('Hel') + chunk('lo') + finish;
            // split mid-line, on purpose
            for (let i = 0; i < wire.length; i += 13) {
              c.enqueue(enc.encode(wire.slice(i, i + 13)));
              await Bun.sleep(0);
            }
            c.close();
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    if (path === '/moved/chat/completions') {
      return new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${elsewhere.port}/steal` } });
    }
    if (path === '/flaky/chat/completions') {
      calls++;
      if (calls === 1)
        return new Response('{"error":{"message":"busy"}}', { status: 429, headers: { 'retry-after': '1' } });
      return new Response(chunk('back') + finish, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (path === '/hold/chat/completions') {
      let markClosed!: () => void;
      closedByClient = new Promise<void>(r => (markClosed = r));
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(chunk('first')));
          },
          pull: () => new Promise<void>(r => (release = r)),
          cancel: markClosed,
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }
    if (path === '/stall/chat/completions') {
      return new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) }), {
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    if (path === '/optional/chat/completions') {
      const text = await req.text();
      bodies.optional = [...(bodies.optional ?? []), text];
      if (text.includes('stream_options'))
        return new Response('{"error":{"message":"unknown field stream_options"}}', { status: 400 });
      return sse(chunk('plain') + finish);
    }
    if (path === '/refused/chat/completions') {
      return new Response('{"error":{"message":"this field is not allowed"}}', { status: 400 });
    }
    if (path === '/quick/chat/completions') {
      if (nth('quick') === 1) return new Response('busy', { status: 429, headers: { 'retry-after-ms': '1' } });
      return sse(chunk('again') + finish);
    }
    if (path === '/long-wait/chat/completions') {
      return new Response('busy', { status: 429, headers: { 'retry-after-ms': '60000' } });
    }
    if (path === '/hiccup/chat/completions') {
      if (nth('hiccup') === 1) return sse('data: {"error":{"message":"overloaded"}}\n\n');
      return sse(chunk('recovered') + finish);
    }
    if (path === '/hiccup-always/chat/completions') {
      return sse('data: {"error":{"message":"overloaded"}}\n\n');
    }
    if (path === '/whole/chat/completions') {
      return Response.json({
        model: 'm',
        choices: [{ message: { content: 'all at once' }, finish_reason: 'stop' }],
      });
    }
    if (path === '/whole-broken/chat/completions') {
      return Response.json({ nothing: 'useful' });
    }
    if (path === '/empty/chat/completions') {
      return sse('');
    }
    if (path === '/no-body/chat/completions') {
      return new Response(null, { status: 204, headers: { 'content-type': 'text/event-stream' } });
    }
    if (path === '/cut/chat/completions') {
      return sse(chunk('half a'));
    }
    if (path === '/no-done/chat/completions') {
      return sse(`${chunk('ends')}data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    }
    return new Response('not found', { status: 404 });
  },
});
afterAll(() => {
  release?.();
  void server.stop(true);
  void elsewhere.stop(true);
});

const base = (p: string) => `http://127.0.0.1:${server.port}/${p}`;
const plan = (p: string): ProviderPlan => ({ wire: 'openai-chat', keyVar: 'K', baseUrl: base(p) });
const req: ModelRequest = { model: 'm', system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] };
type Seen = ModelEvent | { type: 'error'; kind: string; retryable: boolean; status?: number };
const collect = async (it: AsyncIterable<ModelEvent>) => {
  const out: Seen[] = [];
  try {
    for await (const e of it) out.push(e);
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    out.push({
      type: 'error',
      kind: e.kind,
      retryable: e.options.retryable ?? false,
      ...(e.options.status === undefined ? {} : { status: e.options.status }),
    });
  }
  return out;
};

describe('the HTTP adapter over a real socket', () => {
  test('a cross-origin 307 is never followed: the key and body never reach the other host', async () => {
    const events = await collect(createProvider(plan('moved'), { K: KEY }).stream(req, new AbortController().signal));
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'config', retryable: false })]);
    expect(hitByRedirect).toEqual([]);
  });

  test('streams a reply that arrives in pieces cut inside lines, and sends the key only as the bearer', async () => {
    const events = await collect(createProvider(plan('ok'), { K: KEY }).stream(req, new AbortController().signal));
    expect(events.map(e => (e.type === 'text' ? e.delta : e.type))).toEqual(['Hel', 'lo', 'stop']);
    expect(seen.at(-1)?.auth).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(events)).not.toContain('SECRET');
  });

  test('a 429 with Retry-After is waited for (the sleep is injected) and the retry succeeds', async () => {
    const sleeps: number[] = [];
    const events = await collect(
      createProvider(plan('flaky'), { K: KEY }, {}, { sleep: async ms => void sleeps.push(ms) }).stream(
        req,
        new AbortController().signal,
      ),
    );
    expect(sleeps).toEqual([1000]);
    expect(events.map(e => e.type)).toEqual(['text', 'stop']);
  });

  test('cancel while the server holds the connection open ends the stream and closes the socket', async () => {
    const c = new AbortController();
    const out: Seen[] = [];
    try {
      for await (const e of createProvider(plan('hold'), { K: KEY }).stream(req, c.signal)) {
        out.push(e);
        if (e.type === 'text') c.abort();
      }
    } catch (e) {
      expect(e).toBeInstanceOf(ProviderError);
      out.push({ type: 'error', kind: (e as ProviderError).kind, retryable: false });
    }
    expect(out).toEqual([
      { type: 'text', delta: 'first' },
      expect.objectContaining({ type: 'error', kind: 'cancelled' }),
    ]);
    await closedByClient;
  });

  test('a stream that goes silent is cut at the idle timeout with one retryable sentence', async () => {
    const events = await collect(
      createProvider(plan('stall'), { K: KEY }, {}, { idleTimeoutMs: 40, maxRetries: 0 }).stream(
        req,
        new AbortController().signal,
      ),
    );
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'timeout', retryable: true })]);
  });

  test('a closed port is a network error, not an exception, and no address leaks into it', async () => {
    const dead = Bun.serve({ port: 0, fetch: () => new Response('x') });
    const port = dead.port;
    await dead.stop(true);
    const events = await collect(
      createProvider(
        { wire: 'openai-chat', keyVar: 'K', baseUrl: `http://127.0.0.1:${port}/v1` },
        { K: KEY },
        {},
        { maxRetries: 0 },
      ).stream(req, new AbortController().signal),
    );
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'network', retryable: true })]);
    expect(JSON.stringify(events)).not.toContain('127.0.0.1');
  });

  test('a 429 with a 1 ms Retry-After is waited for on the real clock and the retry succeeds', async () => {
    const events = await collect(createProvider(plan('quick'), { K: KEY }).stream(req, new AbortController().signal));
    expect(events.map(e => (e.type === 'text' ? e.delta : e.type))).toEqual(['again', 'stop']);
    expect(tries.quick).toBe(2);
  });

  test('cancelling during a long Retry-After wakes the wait at once and ends as cancelled', async () => {
    const c = new AbortController();
    setTimeout(() => c.abort(), 30);
    const events = await collect(createProvider(plan('long-wait'), { K: KEY }).stream(req, c.signal));
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'cancelled', retryable: false })]);
    // The server asked for 60 s; the test's own 10 s budget fails it if the wait were not woken by the cancel.
  }, 10_000);

  test('a 400 that names stream_options is sent once more without it', async () => {
    const events = await collect(
      createProvider(plan('optional'), { K: KEY }).stream(req, new AbortController().signal),
    );
    expect(events.map(e => (e.type === 'text' ? e.delta : e.type))).toEqual(['plain', 'stop']);
    const sent = (bodies.optional ?? []).map(b => b.includes('stream_options'));
    expect(sent).toEqual([true, false]);
  });

  test('a 400 that does not name the optional field is final: no second request is made to work around it', async () => {
    const events = await collect(createProvider(plan('refused'), { K: KEY }).stream(req, new AbortController().signal));
    expect(events).toEqual([expect.objectContaining({ kind: 'bad-request', status: 400, retryable: false })]);
  });

  test('an error event inside a 200 stream, before any reply, is retried and the retry succeeds', async () => {
    const sleeps: number[] = [];
    const events = await collect(
      createProvider(plan('hiccup'), { K: KEY }, {}, { sleep: async ms => void sleeps.push(ms) }).stream(
        req,
        new AbortController().signal,
      ),
    );
    expect(events.map(e => (e.type === 'text' ? e.delta : e.type))).toEqual(['recovered', 'stop']);
    expect(sleeps).toHaveLength(1);
  });

  test('an error event inside a 200 stream, with no retries left, ends the call with one retryable sentence', async () => {
    const events = await collect(
      createProvider(plan('hiccup-always'), { K: KEY }, {}, { maxRetries: 0 }).stream(
        req,
        new AbortController().signal,
      ),
    );
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'stream', retryable: true })]);
  });

  test('a service that ignored stream and answered with one JSON object is read whole', async () => {
    const events = await collect(createProvider(plan('whole'), { K: KEY }).stream(req, new AbortController().signal));
    expect(events.map(e => (e.type === 'text' ? e.delta : e.type))).toEqual(['all at once', 'stop']);
  });

  test('a JSON answer that holds no reply is one stream error, not a hang', async () => {
    const events = await collect(
      createProvider(plan('whole-broken'), { K: KEY }, {}, { maxRetries: 0 }).stream(req, new AbortController().signal),
    );
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'stream', retryable: true })]);
  });

  test('an empty 200 and a 204 with no body are each one stream error', async () => {
    for (const p of ['empty', 'no-body']) {
      const events = await collect(
        createProvider(plan(p), { K: KEY }, {}, { maxRetries: 0 }).stream(req, new AbortController().signal),
      );
      expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'stream', retryable: true })]);
    }
  });

  test('a stream cut after a delta is not retried (it would double the text): the turn loop decides', async () => {
    const sleeps: number[] = [];
    const events = await collect(
      createProvider(plan('cut'), { K: KEY }, {}, { sleep: async ms => void sleeps.push(ms) }).stream(
        req,
        new AbortController().signal,
      ),
    );
    expect(events).toEqual([
      { type: 'text', delta: 'half a' },
      expect.objectContaining({ type: 'error', kind: 'stream', retryable: true }),
    ]);
    expect(sleeps).toEqual([]);
  });

  test('a stream that closes after the finish reason without [DONE] still completes', async () => {
    const events = await collect(createProvider(plan('no-done'), { K: KEY }).stream(req, new AbortController().signal));
    expect(events.map(e => (e.type === 'text' ? e.delta : e.type))).toEqual(['ends', 'stop']);
  });

  test('a 404 is final and says what to check', async () => {
    const events = await collect(createProvider(plan('nowhere'), { K: KEY }).stream(req, new AbortController().signal));
    expect(events).toEqual([expect.objectContaining({ kind: 'not-found', status: 404, retryable: false })]);
  });
});
