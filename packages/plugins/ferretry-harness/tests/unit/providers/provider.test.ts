import { describe, expect, test } from 'bun:test';
import { createProvider } from '../../../agent/providers/index.ts';
import { ProviderError, type ModelEvent, type ProviderPlan } from '../../../contract/index.ts';
import { collect, harness, live, request, sse, sseResponse, streamOf } from './support.ts';

const KEY = 'sk-SECRET-VALUE-123';
const anthropicPlan: ProviderPlan = { wire: 'anthropic-messages', keyVar: 'ANTHROPIC_API_KEY' };
const chatPlan: ProviderPlan = {
  wire: 'openai-chat',
  keyVar: 'OPENAI_API_KEY',
  baseUrlVar: 'OPENAI_BASE_URL',
  defaultModel: 'deepseek-v4-pro',
};
const responsesPlan: ProviderPlan = { wire: 'openai-responses', keyVar: 'OPENAI_API_KEY' };
const env = { ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: KEY, OPENAI_BASE_URL: 'https://api.deepseek.com/v1' };

const anthropicOk = () =>
  sseResponse(
    sse([
      ['message_start', { type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 5 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }],
      ['message_stop', { type: 'message_stop' }],
    ]),
  );
const chatOk = () =>
  sseResponse(
    sse([
      [undefined, { choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }],
      [undefined, '[DONE]'],
    ]),
  );
const types = (events: readonly { type: string }[]) => events.map(e => e.type);
const fail =
  (status: number, body = '{"error":{"message":"nope"}}', headers: Record<string, string> = {}) =>
  () =>
    new Response(body, { status, headers });

describe('createProvider: configuration', () => {
  test('a missing key is ONE config error that names the variable, and nothing is sent', async () => {
    const h = harness([]);
    const events = await collect(
      createProvider(anthropicPlan, {}, {}, h.deps).stream(request({ model: 'claude-opus-5-5' }), live),
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: 'error',
        kind: 'config',
        message: expect.stringContaining('ANTHROPIC_API_KEY'),
        retryable: false,
      }),
    ]);
    expect(h.sent).toEqual([]);
  });

  test('no model, no base URL, a bad base URL: each one sentence naming what to set', async () => {
    const p = (plan: ProviderPlan, e: Record<string, string>, model = 'm') =>
      collect(createProvider(plan, e, {}, harness([]).deps).stream(request({ model }), live));
    expect((await p(anthropicPlan, { ANTHROPIC_API_KEY: KEY }, ''))[0]).toMatchObject({
      kind: 'config',
      message: expect.stringContaining('no model'),
    });
    expect((await p({ ...chatPlan, defaultModel: undefined }, { OPENAI_API_KEY: KEY }))[0]).toMatchObject({
      message: expect.stringContaining('OPENAI_BASE_URL'),
    });
    expect((await p({ wire: 'openai-chat', keyVar: 'K' }, { K: KEY }))[0]).toMatchObject({
      message: expect.stringContaining('no base URL'),
    });
    expect((await p(chatPlan, { ...env, OPENAI_BASE_URL: 'file:///etc/passwd' }))[0]).toMatchObject({
      message: expect.stringContaining('http(s)'),
    });
    expect((await p(chatPlan, { ...env, OPENAI_BASE_URL: 'http://' }))[0]).toMatchObject({
      message: expect.stringContaining('http(s)'),
    });
  });

  test('the plan model and base URL are used when the request names none; a literal plan base URL wins over the variable', async () => {
    const h = harness([chatOk]);
    await collect(
      createProvider({ ...chatPlan, baseUrl: 'https://plan.example/v1' }, env, {}, h.deps).stream(
        request({ model: '' }),
        live,
      ),
    );
    expect(h.sent[0]?.url).toBe('https://plan.example/v1/chat/completions');
    expect(h.sent[0]?.body.model).toBe('deepseek-v4-pro');
    const g = harness([chatOk]);
    await collect(createProvider(chatPlan, env, {}, g.deps).stream(request(), live));
    expect(g.sent[0]?.url).toBe('https://api.deepseek.com/v1/chat/completions');
  });

  test('each wire sends its own credential header and defaults its own base URL', async () => {
    const a = harness([anthropicOk]);
    await collect(createProvider(anthropicPlan, env, {}, a.deps).stream(request({ model: 'claude-opus-5-5' }), live));
    expect(a.sent[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(a.sent[0]?.headers['x-api-key']).toBe(KEY);
    const t = harness([anthropicOk]);
    await collect(
      createProvider(
        { wire: 'anthropic-messages', keyVar: 'ANTHROPIC_AUTH_TOKEN', baseUrlVar: 'ANTHROPIC_BASE_URL' },
        { ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' },
        {},
        t.deps,
      ).stream(request({ model: 'glm-5.1' }), live),
    );
    expect(t.sent[0]?.url).toBe('https://api.z.ai/api/anthropic/v1/messages');
    expect(t.sent[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    const r = harness([
      sseResponse(
        sse([['response.completed', { type: 'response.completed', response: { status: 'completed', output: [] } }]]),
      ),
    ]);
    await collect(createProvider(responsesPlan, env, {}, r.deps).stream(request({ model: 'gpt-6.1-sol' }), live));
    expect(r.sent[0]?.url).toBe('https://api.openai.com/v1/responses');
  });
});

describe('createProvider: failures are thrown, not yielded', () => {
  test('stream() rejects with a ProviderError that carries one sentence, the kind and the status', async () => {
    const h = harness([fail(401, `{"error":"${KEY}"}`)]);
    const run = async () => {
      for await (const _ of createProvider(chatPlan, env, {}, h.deps).stream(request(), live)) void _;
    };
    const err = (await run().catch((e: unknown) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('ProviderError');
    expect(err.kind).toBe('auth');
    expect(err.options.status).toBe(401);
    expect(err.options.retryable).toBe(false);
    expect(err.sentence).toBe(err.message);
    expect(err.sentence).not.toContain('SECRET');
    expect(String(err.stack)).not.toContain('SECRET');
    const none = (await (async () => {
      for await (const _ of createProvider(chatPlan, {}, {}, harness([]).deps).stream(request(), live)) void _;
    })().catch((e: unknown) => e)) as ProviderError;
    expect(none.options.status).toBeUndefined();
    expect(none.kind).toBe('config');
  });
});

describe('createProvider: retries', () => {
  test('429 with Retry-After waits as told, then succeeds; the same request is sent each time', async () => {
    const h = harness([fail(429, '{}', { 'retry-after': '2' }), fail(529), anthropicOk]);
    const events = await collect(
      createProvider(anthropicPlan, env, {}, h.deps).stream(request({ model: 'claude-opus-5-5' }), live),
    );
    expect(types(events)).toEqual(['text', 'usage', 'stop']);
    expect(h.sleeps).toEqual([2000, 2000]);
    expect(h.sent.length).toBe(3);
    expect(h.sent[2]?.body).toEqual(h.sent[0]?.body);
  });

  test('5xx and a network failure back off exponentially, then give up with one retryable sentence', async () => {
    const h = harness([
      fail(503),
      fail(502),
      new TypeError('fetch failed: ECONNREFUSED https://user:pw@host'),
      fail(500),
    ]);
    const events = await collect(createProvider(chatPlan, env, {}, h.deps).stream(request(), live));
    expect(h.sleeps).toEqual([1000, 2000, 4000]);
    expect(h.sent.length).toBe(4);
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'server', status: 500, retryable: true })]);
    expect(JSON.stringify(events)).not.toContain('pw');
  });

  test('auth, not-found and bad requests are not retried; the error carries no body and no key', async () => {
    for (const status of [400, 401, 403, 404]) {
      const h = harness([fail(status, `{"error":{"message":"bad key ${KEY}"}}`)]);
      const events = await collect(createProvider(chatPlan, env, {}, h.deps).stream(request(), live));
      expect(h.sent.length).toBe(1);
      expect(events.length).toBe(1);
      expect(JSON.stringify(events)).not.toContain('SECRET');
      expect(JSON.stringify(events)).not.toContain('bad key');
      expect(events[0]).toMatchObject({ type: 'error', status, retryable: false });
    }
  });

  test('a Retry-After longer than we will wait fails at once with the rate-limit sentence', async () => {
    const h = harness([fail(429, '{}', { 'retry-after': '3600' })]);
    const events = await collect(createProvider(chatPlan, env, {}, h.deps).stream(request(), live));
    expect(h.sleeps).toEqual([]);
    expect(events).toEqual([expect.objectContaining({ kind: 'rate-limit', status: 429 })]);
  });

  test('a stream that fails BEFORE its first event is retried; one that fails AFTER a delta is not (it would double the text)', async () => {
    const early = harness([
      sseResponse(sse([['error', { type: 'error', error: { type: 'overloaded_error' } }]])),
      anthropicOk,
    ]);
    expect(
      types(
        await collect(
          createProvider(anthropicPlan, env, {}, early.deps).stream(request({ model: 'claude-opus-5-5' }), live),
        ),
      ),
    ).toEqual(['text', 'usage', 'stop']);
    expect(early.sent.length).toBe(2);
    const late = harness([
      sseResponse(
        sse([
          ['message_start', { type: 'message_start', message: {} }],
          ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text' } }],
          [
            'content_block_delta',
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'half' } },
          ],
        ]),
      ),
      anthropicOk,
    ]);
    const events = await collect(
      createProvider(anthropicPlan, env, {}, late.deps).stream(request({ model: 'claude-opus-5-5' }), live),
    );
    expect(late.sent.length).toBe(1);
    expect(events).toEqual([
      { type: 'text', delta: 'half' },
      expect.objectContaining({ type: 'error', kind: 'stream', retryable: true }),
    ]);
  });

  test('a body that throws mid-read after output is an error event, not an exception', async () => {
    const broken = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
          },
          pull() {
            throw new TypeError('socket closed');
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const events = await collect(createProvider(chatPlan, env, {}, harness([broken]).deps).stream(request(), live));
    expect(events).toEqual([
      { type: 'text', delta: 'a' },
      expect.objectContaining({ kind: 'network', retryable: true }),
    ]);
  });
});

describe('createProvider: optional fields a service may refuse', () => {
  test('a 400 about stream_options is answered once with the same request without it', async () => {
    const h = harness([fail(400, '{"error":{"message":"unknown field stream_options"}}'), chatOk]);
    expect(types(await collect(createProvider(chatPlan, env, {}, h.deps).stream(request(), live)))).toEqual([
      'text',
      'stop',
    ]);
    expect(h.sent[0]?.body).toHaveProperty('stream_options');
    expect(h.sent[1]?.body).not.toHaveProperty('stream_options');
    expect(h.sleeps).toEqual([]);
  });

  test('a 400 about cache_control is answered once without the marks; a second 400 is final', async () => {
    const h = harness([fail(400, 'cache_control is not supported'), anthropicOk]);
    await collect(createProvider(anthropicPlan, env, {}, h.deps).stream(request({ model: 'deepseek-v4-pro' }), live));
    expect(JSON.stringify(h.sent[0]?.body)).toContain('cache_control');
    expect(JSON.stringify(h.sent[1]?.body)).not.toContain('cache_control');
    const g = harness([fail(400, 'cache_control'), fail(400, 'cache_control')]);
    const events = await collect(createProvider(anthropicPlan, env, {}, g.deps).stream(request({ model: 'm' }), live));
    expect(g.sent.length).toBe(2);
    expect(events).toEqual([expect.objectContaining({ kind: 'bad-request' })]);
    const other = harness([fail(400, 'something else')]);
    await collect(createProvider(chatPlan, env, {}, other.deps).stream(request(), live));
    expect(other.sent.length).toBe(1);
  });

  test('a JSON reply to a streamed request is read as the whole reply; a body without a reader or a JSON junk body is a stream error', async () => {
    const json = () =>
      new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'whole' } }] }), {
        headers: { 'content-type': 'application/json' },
      });
    expect(await collect(createProvider(chatPlan, env, {}, harness([json]).deps).stream(request(), live))).toEqual([
      { type: 'text', delta: 'whole' },
      { type: 'stop', reason: 'end', message: [{ type: 'text', text: 'whole' }] },
    ]);
    const junk = () => new Response('<html>', { headers: { 'content-type': 'application/json' } });
    expect(
      await collect(createProvider(chatPlan, env, {}, harness([junk, junk, junk, junk]).deps).stream(request(), live)),
    ).toEqual([expect.objectContaining({ kind: 'stream' })]);
    const none = () => new Response(null, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    expect(
      await collect(createProvider(chatPlan, env, {}, harness([none, none, none, none]).deps).stream(request(), live)),
    ).toEqual([expect.objectContaining({ kind: 'stream' })]);
    const anthropicJson = () => new Response('{}', { headers: { 'content-type': 'application/json' } });
    expect(
      await collect(
        createProvider(
          anthropicPlan,
          env,
          {},
          harness([anthropicJson, anthropicJson, anthropicJson, anthropicJson]).deps,
        ).stream(request({ model: 'claude-opus-5-5' }), live),
      ),
    ).toEqual([expect.objectContaining({ kind: 'stream' })]);
  });
});

describe('createProvider: cancel', () => {
  test('an already-cancelled signal sends nothing and ends with one cancelled event', async () => {
    const h = harness([anthropicOk]);
    const c = new AbortController();
    c.abort();
    expect(
      await collect(createProvider(anthropicPlan, env, {}, h.deps).stream(request({ model: 'm' }), c.signal)),
    ).toEqual([expect.objectContaining({ kind: 'cancelled', retryable: false })]);
    expect(h.sent).toEqual([]);
  });

  test('cancelling while the fetch is pending ends the stream, with no retry', async () => {
    const c = new AbortController();
    const h = harness([], {
      fetch: (_url, init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          queueMicrotask(() => c.abort());
        }),
    });
    expect(await collect(createProvider(chatPlan, env, {}, h.deps).stream(request(), c.signal))).toEqual([
      expect.objectContaining({ kind: 'cancelled' }),
    ]);
  });

  test('cancelling while the stream is open ends it after what already arrived', async () => {
    const c = new AbortController();
    const h = harness([], {
      fetch: async (_u, init) => {
        const body = new ReadableStream<Uint8Array>({
          start(ctl) {
            ctl.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
            init.signal?.addEventListener('abort', () => ctl.error(new DOMException('aborted', 'AbortError')));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const out: ModelEvent[] = [];
    const err = await (async () => {
      for await (const e of createProvider(chatPlan, env, {}, h.deps).stream(request(), c.signal)) {
        out.push(e);
        if (e.type === 'text') c.abort();
      }
    })().catch((e: unknown) => e);
    expect(out).toEqual([{ type: 'text', delta: 'a' }]);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe('cancelled');
  });

  test('cancelling during the back-off wait does not send the retry', async () => {
    const c = new AbortController();
    const h = harness([fail(503), anthropicOk], { sleep: async () => c.abort() });
    const events = await collect(
      createProvider(anthropicPlan, env, {}, h.deps).stream(request({ model: 'm' }), c.signal),
    );
    expect(h.sent.length).toBe(1);
    expect(events).toEqual([expect.objectContaining({ kind: 'cancelled' })]);
  });
});

describe('createProvider: renewing an expiring key', () => {
  test('a 401 asks for a fresh key once and sends the same request again with it', async () => {
    const h = harness([fail(401), anthropicOk]);
    let asked = 0;
    const events = await collect(
      createProvider(anthropicPlan, env, { renewKey: async () => (asked++, 'sk-NEW') }, h.deps).stream(
        request({ model: 'claude-opus-5-5' }),
        live,
      ),
    );
    expect(asked).toBe(1);
    expect(types(events)).toEqual(['text', 'usage', 'stop']);
    expect(h.sent.map(s => s.headers['x-api-key'])).toEqual([KEY, 'sk-NEW']);
    expect(h.sent[1]?.body).toEqual(h.sent[0]?.body);
    expect(JSON.stringify(events)).not.toContain('sk-NEW');
  });

  test('a second 401, no new key, the same key, a refusing hook or no hook: the auth error stands, and renew is asked once', async () => {
    const twice = harness([fail(401), fail(401)]);
    let asked = 0;
    const events = await collect(
      createProvider(chatPlan, env, { renewKey: async () => (asked++, 'sk-NEW') }, twice.deps).stream(request(), live),
    );
    expect(asked).toBe(1);
    expect(twice.sent.length).toBe(2);
    expect(events).toEqual([expect.objectContaining({ kind: 'auth', status: 401 })]);
    for (const renewKey of [
      async () => undefined,
      async () => KEY,
      async () => '',
      async (): Promise<string | undefined> => {
        throw new Error(`boom ${KEY}`);
      },
      undefined,
    ]) {
      const h = harness([fail(401)]);
      const out = await collect(
        createProvider(chatPlan, env, renewKey === undefined ? {} : { renewKey }, h.deps).stream(request(), live),
      );
      expect(h.sent.length).toBe(1);
      expect(out).toEqual([expect.objectContaining({ kind: 'auth' })]);
      expect(JSON.stringify(out)).not.toContain('boom');
    }
  });
});

describe('createProvider: the stream is one Responses call', () => {
  test('a recorded Responses stream through the whole path', async () => {
    const text = sse([
      ['response.output_text.delta', { type: 'response.output_text.delta', delta: 'ok' }],
      [
        'response.output_item.done',
        {
          type: 'response.output_item.done',
          output_index: 0,
          item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
        },
      ],
      [
        'response.completed',
        {
          type: 'response.completed',
          response: { status: 'completed', output: [], usage: { input_tokens: 4, output_tokens: 1 } },
        },
      ],
    ]);
    const h = harness([
      () => new Response(streamOf(text, 5), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }),
    ]);
    const events = await collect(
      createProvider(responsesPlan, env, {}, h.deps).stream(request({ model: 'gpt-6.1-sol' }), live),
    );
    expect(types(events)).toEqual(['text', 'usage', 'stop']);
  });
});
