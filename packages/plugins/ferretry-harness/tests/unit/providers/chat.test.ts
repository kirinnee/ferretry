import { describe, expect, test } from 'bun:test';
import {
  buildChat,
  chatUsage,
  createChatDecoder,
  mergeStreamList,
  toChatMessages,
  type ChatOptions,
} from '../../../agent/providers/lib/chat.ts';
import { chatEffortFields, chatSendsReasoning, mistralId, targetOf } from '../../../agent/providers/lib/quirks.ts';
import { createSseParser } from '../../../agent/providers/lib/sse.ts';
import type { Decoded } from '../../../agent/providers/lib/errors.ts';
import type { ModelMessage } from '../../../contract/index.ts';
import { request, sse } from './support.ts';

const opts = (baseUrl: string, model: string, over: Partial<ChatOptions> = {}): ChatOptions => ({
  baseUrl,
  apiKey: 'k-test',
  target: targetOf(baseUrl, model),
  model,
  streamOptions: true,
  ...over,
});

function decode(text: string): Decoded[] {
  const d = createChatDecoder();
  const p = createSseParser();
  const out: Decoded[] = [];
  for (const e of [...p.push(text), ...p.flush()]) out.push(...d.push(e));
  out.push(...d.finish());
  return out;
}
const chunk = (delta: object, finish: string | null = null, extra: object = {}) =>
  [
    undefined,
    { id: 'c', model: 'deepseek-v4-pro', choices: [{ index: 0, delta, finish_reason: finish }], ...extra },
  ] as const;

describe('the chat completions stream', () => {
  test('reasoning, text and a tool call split over chunks; usage arrives after the finish chunk; [DONE] ends it', () => {
    const events = decode(
      sse([
        chunk({ role: 'assistant', reasoning_content: 'hm' }),
        chunk({ reasoning_content: 'm.' }),
        chunk({ content: 'Let me ' }),
        chunk({ content: 'check.' }),
        chunk({
          tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'bash', arguments: '' } }],
        }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"command":' } }] }),
        chunk({
          tool_calls: [
            { index: 0, function: { arguments: '"ls"}' } },
            {
              index: 1,
              id: 'call_b',
              function: { name: 'bash', arguments: '{}' },
              extra_content: { google: { thought_signature: 'T' } },
            },
          ],
        }),
        chunk({}, 'tool_calls'),
        [
          undefined,
          {
            choices: [],
            usage: {
              prompt_tokens: 500,
              completion_tokens: 40,
              prompt_tokens_details: { cached_tokens: 300 },
              completion_tokens_details: { reasoning_tokens: 12 },
              cost: 0.002,
            },
          },
        ],
        [undefined, '[DONE]'],
      ]),
    );
    expect(events).toEqual([
      { type: 'thought', delta: 'hm' },
      { type: 'thought', delta: 'm.' },
      { type: 'text', delta: 'Let me ' },
      { type: 'text', delta: 'check.' },
      { type: 'tool-call', id: 'call_a', name: 'bash', input: { command: 'ls' } },
      { type: 'tool-call', id: 'call_b', name: 'bash', input: {} },
      {
        type: 'usage',
        usage: { input: 500, output: 40, cacheRead: 300, cacheWrite: 0, reasoning: 12, costUsd: 0.002 },
      },
      {
        type: 'stop',
        reason: 'tool-use',
        model: 'deepseek-v4-pro',
        message: [
          { type: 'native', wire: 'openai-chat', value: { reasoning_content: 'hmm.' } },
          { type: 'text', text: 'Let me check.' },
          { type: 'tool-call', id: 'call_a', name: 'bash', input: { command: 'ls' } },
          {
            type: 'tool-call',
            id: 'call_b',
            name: 'bash',
            input: {},
            native: { extra_content: { google: { thought_signature: 'T' } } },
          },
        ],
      },
    ]);
  });

  test('DeepSeek cache hits count as cache reads; a plain finish with no [DONE] still completes', () => {
    expect(chatUsage({ prompt_tokens: 10, completion_tokens: 2, prompt_cache_hit_tokens: 8 })).toEqual({
      input: 10,
      output: 2,
      cacheRead: 8,
      cacheWrite: 0,
    });
    expect(chatUsage({ prompt_tokens_details: { cache_write_tokens: 4 } })).toMatchObject({ cacheWrite: 4 });
    const events = decode(sse([chunk({ content: 'hi' }, 'stop')]));
    expect(events.at(-1)).toMatchObject({ type: 'stop', reason: 'end' });
    expect(events.some(e => e.type === 'usage')).toBe(false);
  });

  test('length and refusals; an id-less call gets one; a call cut by length is invalid', () => {
    const cut = decode(
      sse([
        chunk({ tool_calls: [{ index: 0, function: { name: 'bash', arguments: '{"a' } }] }),
        chunk({}, 'length'),
        [undefined, '[DONE]'],
      ]),
    );
    expect(cut[0]).toMatchObject({ type: 'tool-call', id: 'call_0', invalid: expect.stringContaining('cut off') });
    expect(cut.at(-1)).toMatchObject({ reason: 'length' });
    expect(decode(sse([chunk({ refusal: 'no' }), chunk({}, 'stop')])).at(-1)).toMatchObject({ reason: 'refusal' });
    expect(decode(sse([chunk({ content: 'x' }, 'content_filter')])).at(-1)).toMatchObject({ reason: 'refusal' });
    // some services say "stop" with tool_calls present
    const odd = decode(
      sse([chunk({ tool_calls: [{ index: 0, id: 'z', function: { name: 'bash', arguments: '{}' } }] }, 'stop')]),
    );
    expect(odd.at(-1)).toMatchObject({ reason: 'tool-use' });
  });

  test('errors: an error chunk, an empty stream and a stream cut mid-reply are each one sentence', () => {
    expect(
      decode(sse([[undefined, { error: { code: 'rate_limit_exceeded', message: 'slow down sk-leak' } }]])),
    ).toEqual([expect.objectContaining({ kind: 'rate-limit', retryable: true })]);
    expect(decode(sse([[undefined, { error: 'plain string' }]]))).toEqual([
      expect.objectContaining({ kind: 'stream' }),
    ]);
    expect(decode(sse([[undefined, '[DONE]']]))).toEqual([expect.objectContaining({ kind: 'stream' })]);
    expect(decode(sse([chunk({ content: 'half' })])).at(-1)).toMatchObject({ type: 'error', kind: 'stream' });
    const d = createChatDecoder();
    d.push({ event: undefined, data: JSON.stringify({ error: { type: 'x' } }) });
    expect(d.push({ event: undefined, data: '{}' })).toEqual([]);
    expect(d.finish()).toEqual([]);
    expect(createChatDecoder().push({ event: undefined, data: '{bad' })).toEqual([]);
    expect(createChatDecoder().push({ event: undefined, data: '3' })).toEqual([]);
  });

  test('OpenRouter reasoning_details accumulate by index and type', () => {
    const acc: Record<string, unknown>[] = [];
    mergeStreamList(acc, [{ index: 0, type: 'reasoning.text', text: 'a' }]);
    mergeStreamList(acc, [
      { index: 0, type: 'reasoning.text', text: 'b', signature: 'S' },
      { index: 1, type: 'reasoning.encrypted', data: 'D' },
      'junk',
    ]);
    mergeStreamList(acc, 'not a list');
    expect(acc).toEqual([
      { index: 0, type: 'reasoning.text', text: 'ab', signature: 'S' },
      { index: 1, type: 'reasoning.encrypted', data: 'D' },
    ]);
    const events = decode(
      sse([
        chunk({ reasoning_details: [{ index: 0, type: 'reasoning.text', text: 'x' }] }),
        chunk({ content: 'y' }, 'stop'),
      ]),
    );
    expect(events.at(-1)).toMatchObject({
      message: [
        { type: 'native', value: { reasoning_details: [{ type: 'reasoning.text', text: 'x' }] } },
        { type: 'text' },
      ],
    });
  });

  test('a service that ignored stream answers with one JSON object', () => {
    const d = createChatDecoder();
    const events = d.json!({
      model: 'gpt-x',
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: 'ok',
            reasoning: 'r',
            tool_calls: [
              { id: 't1', type: 'function', function: { name: 'bash', arguments: '{"c":1}' }, extra_content: 1 },
            ],
            reasoning_details: [{ index: 0, type: 'a' }],
          },
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    });
    expect(events.map(e => e.type)).toEqual(['thought', 'text', 'tool-call', 'usage', 'stop']);
    expect(events.at(-1)).toMatchObject({ reason: 'tool-use', model: 'gpt-x' });
    expect(createChatDecoder().json!({ error: { code: 'invalid_api_key' } })).toEqual([
      expect.objectContaining({ kind: 'auth' }),
    ]);
    expect(createChatDecoder().json!({ error: 'x' })).toEqual([expect.objectContaining({ kind: 'stream' })]);
    expect(createChatDecoder().json!({ choices: [{ message: {} }] })).toEqual([
      expect.objectContaining({ kind: 'stream' }),
    ]);
    expect(createChatDecoder().json!('nope')).toEqual([expect.objectContaining({ kind: 'stream' })]);
    expect(
      createChatDecoder().json!({ choices: [{ finish_reason: 'stop', message: { refusal: 'no' } }] }).at(-1),
    ).toMatchObject({ reason: 'refusal' });
  });
});

const turn: ModelMessage[] = [
  { role: 'user', content: 'go' },
  {
    role: 'assistant',
    parts: [
      { type: 'native', wire: 'openai-chat', value: { reasoning_content: 'thinking' } },
      { type: 'text', text: 'ok' },
      { type: 'tool-call', id: 'call_1', name: 'bash', input: { c: 1 }, native: { extra_content: 'E' } },
    ],
  },
  { role: 'tool', callId: 'call_1', text: 'out' },
];

describe('the chat completions request', () => {
  test('a plain OpenAI-compatible endpoint: no reasoning fields back, usage asked for, tools as functions', () => {
    const b = buildChat(request({ model: 'llama', messages: turn }), opts('https://llm.example/v1/', 'llama'));
    expect(b.url).toBe('https://llm.example/v1/chat/completions');
    expect(b.headers.authorization).toBe('Bearer k-test');
    expect(b.body).toMatchObject({ model: 'llama', stream: true, stream_options: { include_usage: true } });
    const msgs = b.body.messages as Record<string, unknown>[];
    expect(msgs[0]).toEqual({ role: 'system', content: 'You are a coding agent.' });
    expect(msgs[2]).toEqual({
      role: 'assistant',
      content: 'ok',
      tool_calls: [
        { extra_content: 'E', id: 'call_1', type: 'function', function: { name: 'bash', arguments: '{"c":1}' } },
      ],
    });
    expect(msgs[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'out' });
    expect((b.body.tools as unknown[])[0]).toEqual({
      type: 'function',
      function: { name: 'bash', description: 'run a command', parameters: expect.any(Object) },
    });
    expect(
      buildChat(request(), opts('https://llm.example/v1', 'llama', { streamOptions: false })).body,
    ).not.toHaveProperty('stream_options');
  });

  test('DeepSeek wants earlier reasoning back, and an empty field on a tool-call turn that had none', () => {
    const msgs = toChatMessages(
      request({ messages: turn }),
      targetOf('https://api.deepseek.com/v1', 'deepseek-v4-pro'),
    );
    expect(msgs[2]).toMatchObject({ reasoning_content: 'thinking' });
    const bare = toChatMessages(
      request({ messages: [{ role: 'assistant', parts: [{ type: 'tool-call', id: 'c', name: 'bash', input: {} }] }] }),
      targetOf('https://api.deepseek.com/v1', 'deepseek-v4-pro'),
    );
    expect(bare[1]).toMatchObject({ content: '', reasoning_content: '' });
    // a reasoning-only reply is still sent; an empty one is not
    const only = toChatMessages(
      request({
        messages: [
          { role: 'assistant', parts: [{ type: 'native', wire: 'openai-chat', value: { reasoning_content: 'r' } }] },
          { role: 'assistant', parts: [] },
        ],
      }),
      targetOf('https://api.deepseek.com/v1', 'deepseek-v4-pro'),
    );
    expect(only.length).toBe(2);
    // a reasoning field named "reasoning" is reused for the filled one
    const named = toChatMessages(
      request({
        messages: [
          {
            role: 'assistant',
            parts: [
              { type: 'native', wire: 'openai-chat', value: { reasoning: 'rr' } },
              { type: 'tool-call', id: 'c', name: 'b', input: {} },
            ],
          },
        ],
      }),
      targetOf('https://api.z.ai/api/paas/v4', 'glm-5.1'),
    );
    expect(named[1]).toMatchObject({ reasoning: 'rr', reasoning_content: 'rr' });
  });

  test('OpenRouter: Claude gets cache marks on the first and last message and the session header', () => {
    const b = buildChat(
      request({
        model: 'anthropic/claude-opus-5-5',
        sessionId: 'sess-1',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: 'b' },
            ],
          },
          { role: 'assistant', parts: [{ type: 'text', text: 'c' }] },
          { role: 'user', content: 'd' },
        ],
      }),
      opts('https://openrouter.ai/api/v1', 'anthropic/claude-opus-5-5'),
    );
    expect(b.headers['x-session-id']).toBe('sess-1');
    const msgs = b.body.messages as { content: unknown }[];
    expect(msgs[0]?.content).toEqual([
      { type: 'text', text: 'You are a coding agent.', cache_control: { type: 'ephemeral' } },
    ]);
    expect(msgs.at(-1)?.content).toEqual([{ type: 'text', text: 'd', cache_control: { type: 'ephemeral' } }]);
    expect(JSON.stringify(msgs[1])).not.toContain('cache_control');
    const arrayLast = buildChat(
      request({
        system: '',
        model: 'anthropic/claude-opus-5-5',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'a' },
              { type: 'image', mediaType: 'image/png', data: 'A' },
            ],
          },
        ],
      }),
      opts('https://openrouter.ai/api/v1', 'anthropic/claude-opus-5-5'),
    );
    expect((arrayLast.body.messages as { content: unknown[] }[])[0]?.content[1]).toMatchObject({
      cache_control: { type: 'ephemeral' },
    });
    expect(
      JSON.stringify(
        buildChat(request({ model: 'openai/gpt-5' }), opts('https://openrouter.ai/api/v1', 'openai/gpt-5')).body,
      ),
    ).not.toContain('cache_control');
  });

  test('Mistral: nine-character call ids kept in step between call and result, and "Done." between a result and a user turn', () => {
    const msgs = toChatMessages(
      request({
        messages: [
          {
            role: 'assistant',
            parts: [
              { type: 'tool-call', id: 'call_abc-123456789', name: 'bash', input: {} },
              { type: 'tool-call', id: 'x', name: 'bash', input: {} },
            ],
          },
          { role: 'tool', callId: 'call_abc-123456789', text: 'r' },
          { role: 'user', content: 'next' },
        ],
      }),
      targetOf('https://api.mistral.ai/v1', 'devstral-2'),
    );
    const calls = (msgs[1] as { tool_calls: { id: string }[] }).tool_calls;
    expect(calls[0]?.id).toBe('callabc12');
    expect(calls[1]?.id.length).toBe(9);
    expect(msgs[2]).toEqual({ role: 'tool', tool_call_id: 'callabc12', content: 'r' });
    expect(msgs[3]).toEqual({ role: 'assistant', content: 'Done.' });
    const ids = new Map<string, string>();
    const hash = () => 'bbbbbbbbbbbbbbbb';
    expect(mistralId('', ids, hash)).toBe('bbbbbbbbb');
    expect(mistralId('!', new Map(), () => '')).toBe('call00001');
    expect(mistralId('a', ids, () => 'cccccccccc')).toBe('accccccccc'.slice(0, 9));
    expect(mistralId('b', ids, () => 'cccccccccc')).toBe('bcccccccc');
    expect(
      mistralId('dup000000', new Map([['x', 'dup000000']]), s => (s.endsWith('x') ? 'eeeeeeeeee' : 'dup000000')),
    ).toBe('eeeeeeeee');
  });

  test('image parts, lone surrogates and the output-cap field name', () => {
    const msgs = toChatMessages(
      request({
        system: 'bad \uD800 lone',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'see' },
              { type: 'image', mediaType: 'image/png', data: 'AAA' },
            ],
          },
        ],
      }),
      targetOf('https://x.test/v1', 'm'),
    );
    expect(msgs[0]?.content).toBe('bad � lone');
    expect(msgs[1]?.content).toEqual([
      { type: 'text', text: 'see' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
    ]);
    expect(
      buildChat(request({ maxOutputTokens: 99 }), opts('https://api.openai.com/v1', 'gpt-5.2')).body,
    ).toMatchObject({ max_completion_tokens: 99 });
    expect(buildChat(request({ maxOutputTokens: 99 }), opts('https://x.test/v1', 'llama')).body).toMatchObject({
      max_tokens: 99,
    });
    expect(
      buildChat(request({ parallelToolCalls: false, extra: { seed: 1 } }), opts('https://x.test/v1', 'llama')).body,
    ).toMatchObject({ parallel_tool_calls: false, seed: 1 });
  });
});

describe('the last step', () => {
  test('tool_choice none only when asked, and only with tools declared', () => {
    expect(buildChat(request({ toolChoice: 'none' }), opts('https://x.test/v1', 'llama')).body).toMatchObject({
      tool_choice: 'none',
    });
    expect(buildChat(request({ toolChoice: 'auto' }), opts('https://x.test/v1', 'llama')).body).not.toHaveProperty(
      'tool_choice',
    );
  });
});

describe('what each service wants for reasoning (Freehand _chat_effort)', () => {
  const f = (url: string, model: string, effort: string) => chatEffortFields(effort, targetOf(url, model));
  test('table', () => {
    expect(chatEffortFields(undefined, targetOf('https://x', 'm'))).toEqual({});
    expect(chatEffortFields('', targetOf('https://x', 'm'))).toEqual({});
    expect(f('https://openrouter.ai/api/v1', 'openai/gpt-5', 'high')).toEqual({ reasoning: { effort: 'high' } });
    expect(f('https://openrouter.ai/api/v1', 'openai/gpt-5', 'none')).toEqual({ reasoning: { effort: 'none' } });
    expect(f('https://api.mistral.ai/v1', 'deepseek-v4-pro', 'off')).toEqual({ reasoning_effort: 'none' });
    expect(f('https://api.deepseek.com', 'deepseek-v4-pro', 'high')).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high',
    });
    expect(f('https://api.deepseek.com', 'deepseek-reasoner', 'high')).toEqual({ thinking: { type: 'enabled' } });
    expect(f('https://api.deepseek.com', 'deepseek-v4-flash', 'none')).toEqual({ thinking: { type: 'disabled' } });
    expect(f('https://api.moonshot.ai/v1', 'kimi-k3', 'high')).toEqual({ reasoning_effort: 'high' });
    expect(f('https://api.moonshot.ai/v1', 'kimi-k3', 'none')).toEqual({});
    expect(f('https://api.moonshot.ai/v1', 'kimi-k2.7', 'high')).toEqual({ thinking: { type: 'enabled' } });
    expect(f('https://api.moonshot.ai/v1', 'kimi-k2.6', 'none')).toEqual({ thinking: { type: 'disabled' } });
    expect(f('https://api.moonshot.ai/v1', 'kimi-k2-old', 'high')).toEqual({});
    expect(f('https://api.z.ai/api/paas/v4', 'glm-5.3', 'high')).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high',
    });
    expect(f('https://api.z.ai/api/paas/v4', 'glm-5.3', 'none')).toEqual({ thinking: { type: 'enabled' } });
    expect(f('https://api.z.ai/api/paas/v4', 'glm-5.2', 'high')).toEqual({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high',
    });
    expect(f('https://api.z.ai/api/paas/v4', 'glm-4.7', 'none')).toEqual({ thinking: { type: 'disabled' } });
    expect(f('https://api.minimax.io/v1', 'minimax-m4', 'high')).toEqual({ reasoning_effort: 'high' });
    expect(f('https://api.minimax.io/v1', 'minimax-m4', 'none')).toEqual({});
    expect(f('https://api.minimax.io/v1', 'minimax-m3.1', 'low')).toEqual({ reasoning_effort: 'low' });
    expect(f('https://api.minimax.io/v1', 'minimax-m3.1', 'off')).toEqual({});
    expect(f('https://api.minimax.io/v1', 'minimax-m3', 'high')).toEqual({ thinking: { type: 'adaptive' } });
    expect(f('https://api.minimax.io/v1', 'minimax-m3', 'none')).toEqual({ thinking: { type: 'disabled' } });
    expect(f('https://api.minimax.io/v1', 'minimax-m2.5', 'high')).toEqual({});
    expect(f('https://dashscope.aliyuncs.com/v1', 'qwen3.8', 'high')).toEqual({
      enable_thinking: true,
      reasoning_effort: 'high',
    });
    expect(f('https://dashscope.aliyuncs.com/v1', 'qwen3', 'high')).toEqual({ enable_thinking: true });
    expect(f('https://dashscope.aliyuncs.com/v1', 'qwen3', 'none')).toEqual({ enable_thinking: false });
    expect(f('https://api.mistral.ai/v1', 'mistral-large-4', 'high')).toEqual({ reasoning_effort: 'high' });
    expect(f('https://api.mistral.ai/v1', 'mistral-large-4', 'none')).toEqual({});
    expect(f('https://api.mistral.ai/v1', 'mistral-medium-3', 'none')).toEqual({ reasoning_effort: 'none' });
    expect(f('https://api.mistral.ai/v1', 'codestral', 'high')).toEqual({});
    expect(f('https://api.groq.com/openai/v1', 'qwen3-32b', 'none')).toEqual({ reasoning_effort: 'none' });
    expect(f('https://api.groq.com/openai/v1', 'gpt-oss-120b', 'none')).toEqual({});
    expect(f('https://api.groq.com/openai/v1', 'gpt-oss-120b', 'high')).toEqual({ reasoning_effort: 'high' });
    expect(f('https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-3-pro', 'none')).toEqual({});
    expect(f('https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-3-pro', 'low')).toEqual({
      reasoning_effort: 'low',
    });
    expect(f('https://api.openai.com/v1', 'gpt-5.2', 'high')).toEqual({ reasoning_effort: 'high' });
    expect(f('https://llm.example/v1', 'llama', 'high')).toEqual({});
  });

  test('when earlier reasoning goes back', () => {
    const r = (url: string, model: string, details = false) => chatSendsReasoning(targetOf(url, model), details);
    expect(r('https://api.deepseek.com', 'deepseek-v4-pro')).toEqual({ send: true, fillEmpty: true });
    expect(r('https://openrouter.ai/api/v1', 'openai/gpt-5')).toEqual({ send: true, fillEmpty: false });
    expect(r('https://llm.example/v1', 'llama')).toEqual({ send: false, fillEmpty: false });
    expect(r('https://llm.example/v1', 'llama', true).send).toBe(true);
    expect(r('https://gw.example/v1', 'glm-5.1')).toEqual({ send: true, fillEmpty: true });
    expect(targetOf('not a url', 'A/B@acct')).toEqual({ host: '', raw: 'a/b@acct', slug: 'b' });
  });
});

describe('tool-call deltas without an index', () => {
  test('a delta without index continues the last open call; a new id opens a new one', () => {
    const events = decode(
      sse([
        chunk({ tool_calls: [{ id: 'call_a', function: { name: 'bash', arguments: '{"command":' } }] }),
        chunk({ tool_calls: [{ function: { arguments: '"ls"}' } }] }),
        chunk({ tool_calls: [{ id: 'call_b', function: { name: 'read', arguments: '{"path":"a"}' } }] }, 'tool_calls'),
        [undefined, '[DONE]'],
      ]),
    );
    const calls = events.filter(e => e.type === 'tool-call');
    expect(calls).toEqual([
      expect.objectContaining({ id: 'call_a', name: 'bash', input: { command: 'ls' } }),
      expect.objectContaining({ id: 'call_b', name: 'read', input: { path: 'a' } }),
    ]);
  });
});
