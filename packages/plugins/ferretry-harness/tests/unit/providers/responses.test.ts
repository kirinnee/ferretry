import { describe, expect, test } from 'bun:test';
import {
  buildResponses,
  createResponsesDecoder,
  responsesEffort,
  responsesUsage,
  toInput,
} from '../../../agent/providers/lib/responses.ts';
import { createSseParser } from '../../../agent/providers/lib/sse.ts';
import type { Decoded } from '../../../agent/providers/lib/errors.ts';
import { request, sse } from './support.ts';

function decode(text: string): Decoded[] {
  const d = createResponsesDecoder();
  const p = createSseParser();
  const out: Decoded[] = [];
  for (const e of [...p.push(text), ...p.flush()]) out.push(...d.push(e));
  out.push(...d.finish());
  return out;
}

const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' };
const message = {
  type: 'message',
  id: 'msg_1',
  role: 'assistant',
  content: [{ type: 'output_text', text: 'Running it.' }],
};
const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'bash', arguments: '{"command":"ls"}' };

describe('the Responses stream', () => {
  test('summary and text deltas, items by output_index, encrypted reasoning kept, usage with cache', () => {
    const events = decode(
      sse([
        ['response.created', { type: 'response.created', response: { id: 'r' } }],
        ['response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', delta: 'think' }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 2, item: call }],
        ['response.output_text.delta', { type: 'response.output_text.delta', delta: 'Run' }],
        ['response.output_text.delta', { type: 'response.output_text.delta', delta: '' }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: reasoning }],
        ['response.output_item.done', { type: 'response.output_item.done', output_index: 1, item: message }],
        [
          'response.completed',
          {
            type: 'response.completed',
            response: {
              status: 'completed',
              model: 'gpt-6.1-sol',
              output: [],
              usage: {
                input_tokens: 900,
                output_tokens: 60,
                input_tokens_details: { cached_tokens: 512, cache_write_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 20 },
              },
            },
          },
        ],
        [undefined, '[DONE]'],
      ]),
    );
    expect(events).toEqual([
      { type: 'thought', delta: 'think' },
      { type: 'text', delta: 'Run' },
      { type: 'tool-call', id: 'call_1', name: 'bash', input: { command: 'ls' } },
      { type: 'usage', usage: { input: 900, output: 60, cacheRead: 512, cacheWrite: 0, reasoning: 20 } },
      {
        type: 'stop',
        reason: 'tool-use',
        model: 'gpt-6.1-sol',
        message: [
          { type: 'native', wire: 'openai-responses', value: reasoning },
          { type: 'text', text: 'Running it.' },
          { type: 'tool-call', id: 'call_1', name: 'bash', input: { command: 'ls' } },
        ],
      },
    ]);
  });

  test('without streamed items the final response output is used; a reasoning item without encrypted content is not kept; other items are kept verbatim', () => {
    const events = decode(
      sse([
        [
          'response.completed',
          {
            type: 'response.completed',
            response: {
              status: 'completed',
              output: [
                { type: 'reasoning', id: 'x', summary: [] },
                { type: 'web_search_call', id: 'w' },
                { type: 'function_call', id: 'f' },
                message,
              ],
            },
          },
        ],
      ]),
    );
    expect(events).toEqual([
      { type: 'tool-call', id: 'f', name: '', input: {} },
      {
        type: 'stop',
        reason: 'tool-use',
        message: [
          { type: 'native', wire: 'openai-responses', value: { type: 'web_search_call', id: 'w' } },
          { type: 'tool-call', id: 'f', name: '', input: {} },
          { type: 'text', text: 'Running it.' },
        ],
      },
    ]);
  });

  test('incomplete: output limit cuts calls; a content filter and a refusal part end as refusals', () => {
    const cut = decode(
      sse([
        [
          'response.output_item.done',
          { type: 'response.output_item.done', output_index: 0, item: { ...call, arguments: '{"command":"e' } },
        ],
        [
          'response.incomplete',
          {
            type: 'response.incomplete',
            response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
          },
        ],
      ]),
    );
    expect(cut[0]).toMatchObject({ type: 'tool-call', invalid: expect.stringContaining('cut off') });
    expect(cut.at(-1)).toMatchObject({ reason: 'length' });
    const filtered = decode(
      sse([
        [
          'response.incomplete',
          {
            type: 'response.incomplete',
            response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] },
          },
        ],
      ]),
    );
    expect(filtered.at(-1)).toMatchObject({ reason: 'refusal' });
    const refused = decode(
      sse([
        [
          'response.completed',
          {
            type: 'response.completed',
            response: {
              status: 'completed',
              output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'no' }] }],
            },
          },
        ],
      ]),
    );
    expect(refused.at(-1)).toMatchObject({ reason: 'refusal', message: [] });
    expect(
      decode(
        sse([
          [
            'response.completed',
            {
              type: 'response.completed',
              response: {
                status: 'completed',
                output: [{ type: 'function_call', call_id: 'a', name: 'n', arguments: '{bad' }],
              },
            },
          ],
        ]),
      )[0],
    ).toMatchObject({ invalid: expect.stringContaining('not valid JSON') });
  });

  test('failures: response.failed and error events map by code and carry no body; a stream with no end is a stream error', () => {
    expect(
      decode(
        sse([
          [
            'response.failed',
            { type: 'response.failed', response: { error: { code: 'server_error', message: 'oops sk-leak' } } },
          ],
        ]),
      ),
    ).toEqual([expect.objectContaining({ kind: 'server', retryable: true })]);
    expect(decode(sse([['error', { type: 'error', code: 'context_length_exceeded', message: 'too long' }]]))).toEqual([
      expect.objectContaining({ kind: 'context-length', retryable: false }),
    ]);
    expect(decode(sse([['error', { type: 'error', error: { code: 'rate_limit_exceeded' } }]]))).toEqual([
      expect.objectContaining({ kind: 'rate-limit' }),
    ]);
    expect(
      decode(sse([['response.output_text.delta', { type: 'response.output_text.delta', delta: 'x' }]])).at(-1),
    ).toMatchObject({ type: 'error', kind: 'stream' });
    const d = createResponsesDecoder();
    expect(d.push({ event: undefined, data: 'bad json' })).toEqual([]);
    expect(d.push({ event: undefined, data: '5' })).toEqual([]);
    expect(d.push({ event: 'response.unknown', data: '{}' })).toEqual([]);
    expect(d.push({ event: 'response.output_item.done', data: '{"item":3}' })).toEqual([]);
    d.push({ event: 'error', data: '{}' });
    expect(d.push({ event: undefined, data: '{"type":"response.output_text.delta","delta":"z"}' })).toEqual([]);
  });

  const decodeJson = (body: unknown) => createResponsesDecoder().json?.(body) ?? [];

  test('a service that ignored stream answers with one JSON object', () => {
    const events = decodeJson({
      status: 'completed',
      model: 'm',
      output: [message, 'junk', { type: 'message', content: [{ type: 'refusal' }] }, call],
      usage: { input_tokens: 5, output_tokens: 1 },
    });
    expect(events.map(e => e.type)).toEqual(['text', 'tool-call', 'usage', 'stop']);
    expect(decodeJson({ error: { code: 'invalid_api_key' } })).toEqual([expect.objectContaining({ kind: 'auth' })]);
    expect(decodeJson({ status: 'queued' })).toEqual([expect.objectContaining({ kind: 'stream' })]);
    expect(decodeJson(null)).toEqual([expect.objectContaining({ kind: 'stream' })]);
  });

  test('usage and effort names', () => {
    expect(responsesUsage({})).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(responsesEffort('max')).toBe('xhigh');
    expect(responsesEffort('none')).toBe('none');
  });
});

describe('the Responses request', () => {
  const uuid = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';

  test('stateless: store off, encrypted reasoning asked for, cache key and session header, the model as given', () => {
    const b = buildResponses(
      request({ sessionId: uuid, effort: 'high', reasoningSummary: 'auto', maxOutputTokens: 4000 }),
      { baseUrl: 'https://api.openai.com/v1/', apiKey: 'sk-test', model: 'gpt-6.1-sol' },
    );
    expect(b.url).toBe('https://api.openai.com/v1/responses');
    expect(b.headers).toMatchObject({ authorization: 'Bearer sk-test', session_id: uuid });
    expect(b.body).toMatchObject({
      model: 'gpt-6.1-sol',
      instructions: 'You are a coding agent.',
      store: false,
      include: ['reasoning.encrypted_content'],
      stream: true,
      prompt_cache_key: uuid,
      parallel_tool_calls: true,
      reasoning: { effort: 'high', summary: 'auto' },
      max_output_tokens: 4000,
    });
    expect((b.body.tools as unknown[])[0]).toEqual({
      type: 'function',
      name: 'bash',
      description: 'run a command',
      parameters: expect.any(Object),
      strict: false,
    });
  });

  test('the last step may not call a tool: tool_choice none; otherwise none is sent', () => {
    const o = { baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' };
    expect(buildResponses(request({ toolChoice: 'none' }), o).body).toMatchObject({ tool_choice: 'none' });
    expect(buildResponses(request({ toolChoice: 'auto' }), o).body).not.toHaveProperty('tool_choice');
  });

  test('a session id that is not a UUID is a cache key but no session header; defaults and extra', () => {
    const b = buildResponses(
      request({ sessionId: 'sess-1', parallelToolCalls: false, extra: { service_tier: 'priority' } }),
      { baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    );
    expect(b.headers).not.toHaveProperty('session_id');
    expect(b.body).toMatchObject({
      prompt_cache_key: 'sess-1',
      parallel_tool_calls: false,
      service_tier: 'priority',
      reasoning: { effort: 'medium' },
    });
    const bare = buildResponses(request(), { baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' });
    expect(bare.body).not.toHaveProperty('prompt_cache_key');
    expect(bare.body).not.toHaveProperty('max_output_tokens');
  });

  test('the input: ids are stripped, reasoning without encrypted content stays home, order is kept, results are outputs', () => {
    const input = toInput([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'see' },
          { type: 'image', mediaType: 'image/png', data: 'AAA' },
        ],
      },
      { role: 'user', content: 'plain' },
      {
        role: 'assistant',
        parts: [
          { type: 'native', wire: 'openai-responses', value: reasoning },
          { type: 'native', wire: 'openai-responses', value: { type: 'reasoning', id: 'bare', summary: [] } },
          { type: 'native', wire: 'openai-responses', value: 'junk' },
          { type: 'native', wire: 'anthropic-messages', value: { type: 'thinking' } },
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
          { type: 'tool-call', id: 'call_1', name: 'bash', input: { c: 1 } },
          { type: 'text', text: 'after' },
        ],
      },
      { role: 'tool', callId: 'call_1', text: 'out\uD800' },
    ]);
    expect(input).toEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: 'see' },
          { type: 'input_image', image_url: 'data:image/png;base64,AAA' },
        ],
      },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'plain' }] },
      { type: 'reasoning', summary: [], encrypted_content: 'ENC' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ab' }] },
      { type: 'function_call', call_id: 'call_1', name: 'bash', arguments: '{"c":1}' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'after' }] },
      { type: 'function_call_output', call_id: 'call_1', output: 'out�' },
    ]);
  });
});
