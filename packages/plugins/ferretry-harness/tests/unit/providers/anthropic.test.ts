import { describe, expect, test } from 'bun:test';
import {
  anthropicStopReason,
  anthropicUrl,
  buildAnthropic,
  createAnthropicDecoder,
  toApiMessages,
  type AnthropicOptions,
} from '../../../agent/providers/lib/anthropic.ts';
import { createSseParser } from '../../../agent/providers/lib/sse.ts';
import { targetOf } from '../../../agent/providers/lib/quirks.ts';
import type { Decoded } from '../../../agent/providers/lib/errors.ts';
import { request, sse } from './support.ts';

const opts = (over: Partial<AnthropicOptions> = {}): AnthropicOptions => {
  const baseUrl = over.baseUrl ?? 'https://api.anthropic.com';
  const model = over.model ?? 'claude-opus-5-5';
  return {
    baseUrl,
    apiKey: 'sk-ant-test',
    bearer: false,
    target: targetOf(baseUrl, model),
    model,
    cacheMarks: true,
    ...over,
  };
};

function decode(text: string): Decoded[] {
  const d = createAnthropicDecoder();
  const p = createSseParser();
  const out: Decoded[] = [];
  for (const e of [...p.push(text), ...p.flush()]) out.push(...d.push(e));
  out.push(...d.finish());
  return out;
}

const start = (extra: object = {}) =>
  [
    'message_start',
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        model: 'claude-opus-5-5',
        usage: { input_tokens: 12, cache_read_input_tokens: 100, cache_creation_input_tokens: 30, output_tokens: 1 },
        ...extra,
      },
    },
  ] as const;

describe('the Anthropic Messages stream', () => {
  test('thinking (with its signature), text and a tool call: deltas out as they come, the message whole at the stop', () => {
    const events = decode(
      sse([
        start(),
        [
          'content_block_start',
          { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
        ],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me ' } },
        ],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'look.' } },
        ],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG==' } },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Running ' } },
        ],
        ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'it.' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 1 }],
        [
          'content_block_start',
          {
            type: 'content_block_start',
            index: 2,
            content_block: { type: 'tool_use', id: 'toolu_1', name: 'bash', input: {} },
          },
        ],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"command":' } },
        ],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"ls"}' } },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 2 }],
        ['ping', { type: 'ping' }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 77 } }],
        ['message_stop', { type: 'message_stop' }],
      ]),
    );
    expect(events).toEqual([
      { type: 'thought', delta: 'Let me ' },
      { type: 'thought', delta: 'look.' },
      { type: 'text', delta: 'Running ' },
      { type: 'text', delta: 'it.' },
      { type: 'tool-call', id: 'toolu_1', name: 'bash', input: { command: 'ls' } },
      { type: 'usage', usage: { input: 142, output: 77, cacheRead: 100, cacheWrite: 30 } },
      {
        type: 'stop',
        reason: 'tool-use',
        model: 'claude-opus-5-5',
        message: [
          {
            type: 'native',
            wire: 'anthropic-messages',
            value: { type: 'thinking', thinking: 'Let me look.', signature: 'SIG==' },
          },
          { type: 'text', text: 'Running it.' },
          { type: 'tool-call', id: 'toolu_1', name: 'bash', input: { command: 'ls' } },
        ],
      },
    ]);
  });

  test('redacted thinking and unknown blocks are kept verbatim; a call with no arguments has input {}', () => {
    const events = decode(
      sse([
        start(),
        [
          'content_block_start',
          { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'ENC' } },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        [
          'content_block_start',
          {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'server_tool_use', id: 's1', name: 'web_search', input: { q: 'x' } },
          },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 1 }],
        [
          'content_block_start',
          {
            type: 'content_block_start',
            index: 2,
            content_block: { type: 'tool_use', id: 't', name: 'noargs', input: {} },
          },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 2 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }],
        ['message_stop', { type: 'message_stop' }],
      ]),
    );
    const stop = events.find(e => e.type === 'stop');
    expect(stop).toMatchObject({
      message: [
        { type: 'native', value: { type: 'redacted_thinking', data: 'ENC' } },
        { type: 'native', value: { type: 'server_tool_use', id: 's1' } },
        { type: 'tool-call', id: 't', name: 'noargs', input: {} },
      ],
    });
  });

  test('a reply cut by max_tokens marks its tool calls invalid so they never run', () => {
    const events = decode(
      sse([
        start(),
        [
          'content_block_start',
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 't', name: 'bash', input: {} },
          },
        ],
        [
          'content_block_delta',
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: '{"command":"ec' },
          },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 9 } }],
        ['message_stop', { type: 'message_stop' }],
      ]),
    );
    expect(events[0]).toMatchObject({ type: 'tool-call', invalid: expect.stringContaining('cut off') });
    expect(events.at(-1)).toMatchObject({ type: 'stop', reason: 'length' });
  });

  test('invalid JSON arguments are flagged on a complete reply', () => {
    const events = decode(
      sse([
        start(),
        [
          'content_block_start',
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 't', name: 'bash', input: {} },
          },
        ],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{oops' } },
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' } }],
        ['message_stop', { type: 'message_stop' }],
      ]),
    );
    expect(events[0]).toMatchObject({
      type: 'tool-call',
      input: {},
      invalid: expect.stringContaining('not valid JSON'),
    });
  });

  test('stop reasons', () => {
    expect(['end_turn', 'stop_sequence', 'pause_turn', undefined].map(anthropicStopReason)).toEqual([
      'end',
      'end',
      'end',
      'end',
    ]);
    expect(anthropicStopReason('tool_use')).toBe('tool-use');
    expect(anthropicStopReason('max_tokens')).toBe('length');
    expect(anthropicStopReason('refusal')).toBe('refusal');
    expect(anthropicStopReason('model_context_window_exceeded')).toBe('context-full');
  });

  test('an error event in the stream is one retryable sentence with no body', () => {
    const events = decode(
      sse([
        start(),
        ['error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded sk-ant-leak' } }],
      ]),
    );
    expect(events).toEqual([expect.objectContaining({ type: 'error', kind: 'overloaded', retryable: true })]);
    expect(JSON.stringify(events)).not.toContain('leak');
  });

  test('a stream that ends before any stop reason is a stream error; one that has the reason but no message_stop is a reply', () => {
    expect(decode(sse([start()]))).toEqual([expect.objectContaining({ type: 'error', kind: 'stream' })]);
    expect(decode(sse([start(), ['message_stop', { type: 'message_stop' }]]))).toEqual([
      expect.objectContaining({ kind: 'stream' }),
    ]);
    const ok = decode(
      sse([
        start(),
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } }],
      ]),
    );
    expect(ok.at(-1)).toMatchObject({ type: 'stop', reason: 'end' });
  });

  test('events after the end are ignored; junk data is skipped', () => {
    const d = createAnthropicDecoder();
    expect(d.push({ event: undefined, data: 'not json' })).toEqual([]);
    expect(d.push({ event: undefined, data: '[1]' })).toEqual([]);
    d.push({ event: 'error', data: JSON.stringify({ type: 'error', error: { type: 'api_error' } }) });
    expect(d.push({ event: 'ping', data: '{"type":"ping"}' })).toEqual([]);
    expect(d.finish()).toEqual([]);
    expect(
      d.push({
        event: undefined,
        data: JSON.stringify({ type: 'content_block_delta', index: 9, delta: { type: 'text_delta', text: 'x' } }),
      }),
    ).toEqual([]);
  });

  test('a delta for an unknown block and an unknown delta kind are ignored', () => {
    const events = decode(
      sse([
        start(),
        ['content_block_delta', { type: 'content_block_delta', index: 4, delta: { type: 'text_delta', text: 'lost' } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'citations_delta' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' } }],
        ['message_stop', { type: 'message_stop' }],
      ]),
    );
    expect(events.map(e => e.type)).toEqual(['usage', 'stop']);
  });
});

describe('the Anthropic Messages request', () => {
  test('url, headers and the base body', () => {
    const b = buildAnthropic(request({ model: 'claude-opus-5-5' }), opts());
    expect(b.url).toBe('https://api.anthropic.com/v1/messages');
    expect(b.headers).toMatchObject({ 'x-api-key': 'sk-ant-test', 'anthropic-version': '2023-06-01' });
    expect(b.headers.authorization).toBeUndefined();
    expect(b.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 128_000,
      stream: true,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
    });
    expect(anthropicUrl('https://x.test/anthropic/')).toBe('https://x.test/anthropic/v1/messages');
    expect(anthropicUrl('https://x.test/v1')).toBe('https://x.test/v1/messages');
    expect(buildAnthropic(request(), opts({ bearer: true })).headers).toMatchObject({
      authorization: 'Bearer sk-ant-test',
    });
  });

  test('Z.ai is told which session a call belongs to, so it finds the cached prompt again; nobody else is', () => {
    const header = (baseUrl: string, sessionId?: string) =>
      buildAnthropic(request({ sessionId }), opts({ baseUrl, model: 'glm-5.4' })).headers['x-session-id'];
    expect(header('https://api.z.ai/api/anthropic', 'sess-1')).toBe('sess-1');
    expect(header('https://open.bigmodel.cn/api/anthropic', 'sess-1')).toBe('sess-1');
    expect(header('https://api.z.ai/api/anthropic')).toBeUndefined();
    expect(header('https://api.deepseek.com/anthropic', 'sess-1')).toBeUndefined();
    expect(header('https://api.z.ai.example.test/anthropic', 'sess-1')).toBeUndefined();
  });

  test('cache marks: tools, system, the end of the last request and the last message — four at most', () => {
    const b = buildAnthropic(
      request({
        messages: [
          { role: 'user', content: 'one' },
          {
            role: 'assistant',
            parts: [
              { type: 'text', text: 'two' },
              { type: 'tool-call', id: 'a', name: 'bash', input: {} },
            ],
          },
          { role: 'tool', callId: 'a', text: 'out' },
          {
            role: 'assistant',
            parts: [
              {
                type: 'native',
                wire: 'anthropic-messages',
                value: { type: 'thinking', thinking: 'x', signature: 's' },
              },
              { type: 'text', text: 'three' },
            ],
          },
          { role: 'user', content: 'four' },
        ],
      }),
      opts(),
    );
    const json = JSON.stringify(b.body);
    expect(json.match(/cache_control/g)?.length).toBe(4);
    const tools = b.body.tools as { cache_control?: unknown }[];
    expect(tools[0]?.cache_control).toEqual({ type: 'ephemeral' });
    const msgs = b.body.messages as { role: string; content: { cache_control?: unknown }[] }[];
    expect(msgs.at(-1)?.content.at(-1)?.cache_control).toBeDefined();
    // the end of the previous request = the tool result before the last assistant message
    expect(msgs[2]?.content.at(-1)?.cache_control).toBeDefined();
    expect(buildAnthropic(request(), opts({ cacheMarks: false })).body).not.toHaveProperty('system.0.cache_control');
    expect(JSON.stringify(buildAnthropic(request(), opts({ cacheMarks: false })).body)).not.toContain('cache_control');
  });

  test('a thinking block goes back with its signature, and the unsendable ones are dropped', () => {
    const msgs = toApiMessages([
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        parts: [
          { type: 'native', wire: 'anthropic-messages', value: { type: 'thinking', thinking: 'a', signature: 'S' } },
          {
            type: 'native',
            wire: 'anthropic-messages',
            value: { type: 'thinking', thinking: 'cut off', signature: '' },
          },
          { type: 'native', wire: 'anthropic-messages', value: { type: 'redacted_thinking', data: '' } },
          { type: 'native', wire: 'anthropic-messages', value: { type: 'redacted_thinking', data: 'R' } },
          { type: 'native', wire: 'openai-chat', value: { reasoning_content: 'other wire' } },
          { type: 'text', text: '' },
          { type: 'text', text: 'ok' },
        ],
      },
      { role: 'assistant', parts: [{ type: 'text', text: '' }] },
    ]);
    expect(msgs).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'q' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'a', signature: 'S' },
          { type: 'redacted_thinking', data: 'R' },
          { type: 'text', text: 'ok' },
        ],
      },
    ]);
  });

  test('results of parallel calls join into one user message, results before text, ids scrubbed, errors flagged', () => {
    const msgs = toApiMessages([
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        parts: [
          { type: 'tool-call', id: 'a.1', name: 'bash', input: { c: 1 } },
          { type: 'tool-call', id: 'b:2', name: 'bash', input: undefined },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'steer' },
          { type: 'image', mediaType: 'image/png', data: 'AAA' },
        ],
      },
      { role: 'tool', callId: 'a.1', text: 'one' },
      { role: 'tool', callId: 'b:2', text: 'two', isError: true },
      { role: 'user', content: '' },
    ]);
    expect(msgs[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'a_1', name: 'bash', input: { c: 1 } },
        { type: 'tool_use', id: 'b_2', name: 'bash', input: {} },
      ],
    });
    expect(msgs[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'a_1', content: 'one' },
        { type: 'tool_result', tool_use_id: 'b_2', content: 'two', is_error: true },
        { type: 'text', text: 'steer' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
      ],
    });
    expect(msgs.length).toBe(3);
  });

  test('effort: older Claude gets neither field, none turns thinking off, minimal is low, a summary asks for a display', () => {
    const body = (model: string, over = {}) => buildAnthropic(request({ model, ...over }), opts({ model })).body;
    expect(body('claude-sonnet-4-5')).toMatchObject({ max_tokens: 64_000 });
    expect(body('claude-sonnet-4-5')).not.toHaveProperty('thinking');
    expect(body('claude-opus-5-5', { effort: 'none' })).toMatchObject({ thinking: { type: 'disabled' } });
    expect(body('claude-opus-5-5', { effort: 'none' })).not.toHaveProperty('output_config');
    expect(body('claude-opus-5-5', { effort: 'minimal' })).toMatchObject({ output_config: { effort: 'low' } });
    expect(body('claude-opus-5-5', { reasoningSummary: 'auto' })).toMatchObject({
      thinking: { type: 'adaptive', display: 'summarized' },
    });
  });

  test('a compatible (non-Claude) service gets the thinking toggle, a smaller output cap and no eager tool streaming', () => {
    const o = opts({ baseUrl: 'https://api.deepseek.com/anthropic', model: 'deepseek-v4-pro' });
    const b = buildAnthropic(request({ model: 'deepseek-v4-pro', effort: 'high' }), o);
    expect(b.body).toMatchObject({
      max_tokens: 32_000,
      thinking: { type: 'enabled' },
      output_config: { effort: 'high' },
    });
    expect(JSON.stringify(b.body)).not.toContain('eager_input_streaming');
    const off = buildAnthropic(
      request({ model: 'glm-5.1', effort: 'none' }),
      opts({ baseUrl: 'https://api.z.ai/api/anthropic', model: 'glm-5.1' }),
    );
    expect(off.body).toMatchObject({ thinking: { type: 'disabled' } });
    expect(off.body).not.toHaveProperty('output_config');
    expect(JSON.stringify(buildAnthropic(request(), opts()).body)).toContain('eager_input_streaming');
  });

  test('the last step may not call a tool: tool_choice none, with the tools still declared', () => {
    const b = buildAnthropic(request({ toolChoice: 'none' }), opts());
    expect(b.body).toMatchObject({ tool_choice: { type: 'none' } });
    expect(b.body).toHaveProperty('tools');
    expect(buildAnthropic(request({ toolChoice: 'auto' }), opts()).body).not.toHaveProperty('tool_choice');
  });

  test('parallel off, no tools, no system, an explicit output cap and extra fields that win', () => {
    const b = buildAnthropic(
      request({ parallelToolCalls: false, maxOutputTokens: 500, extra: { max_tokens: 7, top_k: 3 } }),
      opts(),
    );
    expect(b.body).toMatchObject({
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      max_tokens: 7,
      top_k: 3,
    });
    const bare = buildAnthropic(request({ tools: [], system: '' }), opts());
    expect(bare.body).not.toHaveProperty('tools');
    expect(bare.body).not.toHaveProperty('system');
  });
});

describe('usage and max_tokens', () => {
  test('a message_delta that repeats input_tokens as 0 does not zero the input count', () => {
    const events = decode(
      sse([
        start({ usage: { input_tokens: 40, output_tokens: 1 } }),
        [
          'message_delta',
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 0, output_tokens: 3 } },
        ],
        ['message_stop', { type: 'message_stop' }],
      ]),
    );
    expect(events.find(e => e.type === 'usage')).toMatchObject({ usage: { input: 40, output: 3 } });
  });

  test('older Claude gets a max_tokens its model accepts; an unknown old model gets the smallest', () => {
    const max = (model: string) => buildAnthropic(request({ model }), opts({ model })).body.max_tokens;
    expect(max('claude-3-haiku-20240307')).toBe(4096);
    expect(max('claude-3-opus-20240229')).toBe(4096);
    expect(max('claude-3-sonnet-20240229')).toBe(4096);
    expect(max('claude-3-future')).toBe(4096);
    expect(max('claude-3-5-sonnet-20241022')).toBe(8192);
    expect(max('claude-3-7-sonnet-20250219')).toBe(8192);
    expect(max('claude-opus-4-0')).toBe(32_000);
    expect(max('gw-claude-opus-4-1-20250805')).toBe(32_000);
    expect(max('claude-opus-4-5')).toBe(64_000);
    expect(max('claude-haiku-4-5')).toBe(64_000);
  });
});
