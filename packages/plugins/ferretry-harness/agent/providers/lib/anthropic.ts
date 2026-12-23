// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/providers.py (Anthropic.params, sendable, joined_results, cache_points, tools, send usage) and anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/provider/transform.ts (empty-content filter, tool-id scrub) — MIT, Copyright (c) Microsoft Corporation. / Copyright (c) 2025 opencode. Changes: no SDK — the Messages request and its SSE stream are built and read directly; cache marks are explicit block marks.
import { errorEvent, type Decoded, kindForCode, safeCode } from './errors.ts';
import { isRecord, num, parseArguments, rec, str, type Json } from './json.ts';
import {
  isAnthropicHost,
  isClaudeName,
  isZaiHost,
  lacksAdaptiveThinking,
  oldClaudeMaxTokens,
  sanitizeSurrogates,
  scrubClaudeId,
  type Target,
} from './quirks.ts';
import type { SseEvent } from './sse.ts';
import type { AssistantPart, ModelMessage, ModelRequest, StopReason, Usage } from '../../../contract/index.ts';

type Block = Record<string, unknown>;
type ApiMessage = { role: 'user' | 'assistant'; content: Block[] };

const CACHE: Json = { type: 'ephemeral' };
const NEW_CLAUDE_MAX_TOKENS = 128_000;
const OTHER_MAX_TOKENS = 32_000;

const KEPT_BLOCK = (b: Block): boolean => {
  switch (b.type) {
    case 'thinking':
      return typeof b.signature === 'string' && b.signature !== '';
    case 'redacted_thinking':
      return typeof b.data === 'string' && b.data !== '';
    case 'text':
      return typeof b.text === 'string' && b.text !== '';
    default:
      return true;
  }
};

function assistantBlocks(parts: readonly AssistantPart[]): Block[] {
  const out: Block[] = [];
  for (const p of parts) {
    if (p.type === 'text') out.push({ type: 'text', text: sanitizeSurrogates(p.text) });
    else if (p.type === 'tool-call')
      out.push({ type: 'tool_use', id: scrubClaudeId(p.id), name: p.name, input: p.input ?? {} });
    else if (p.wire === 'anthropic-messages' && isRecord(p.value)) out.push({ ...p.value });
  }
  return out.filter(KEPT_BLOCK);
}

/** The API's `messages`: tool results of consecutive tool messages (and the user text after them) join into one user message. */
export function toApiMessages(messages: readonly ModelMessage[]): ApiMessage[] {
  const out: ApiMessage[] = [];
  const push = (role: 'user' | 'assistant', blocks: Block[]): void => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last !== undefined && last.role === role && role === 'user') last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'user') {
      if (typeof m.content === 'string')
        push('user', m.content === '' ? [] : [{ type: 'text', text: sanitizeSurrogates(m.content) }]);
      else {
        push(
          'user',
          m.content
            .map(
              (p): Block =>
                p.type === 'text'
                  ? { type: 'text', text: sanitizeSurrogates(p.text) }
                  : { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } },
            )
            .filter(KEPT_BLOCK),
        );
      }
    } else if (m.role === 'assistant') {
      push('assistant', assistantBlocks(m.parts));
    } else {
      const block: Block = {
        type: 'tool_result',
        tool_use_id: scrubClaudeId(m.callId),
        content: sanitizeSurrogates(m.text),
      };
      if (m.isError === true) block.is_error = true;
      // tool_result blocks must come first in a user message: keep the ones already there before any text.
      const last = out[out.length - 1];
      if (last !== undefined && last.role === 'user') {
        const firstText = last.content.findIndex(b => b.type !== 'tool_result');
        if (firstText < 0) last.content.push(block);
        else last.content.splice(firstText, 0, block);
      } else out.push({ role: 'user', content: [block] });
    }
  }
  return out;
}

function markLast(msg: ApiMessage | undefined): void {
  if (msg === undefined) return;
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const b = msg.content[i];
    if (b === undefined || b.type === 'thinking' || b.type === 'redacted_thinking' || 'cache_control' in b) continue;
    msg.content[i] = { ...b, cache_control: CACHE };
    return;
  }
}

/**
 * Up to four breakpoints per request, the API's limit: the tool list, the system prompt, the end of the previous request
 * (the message before the last assistant reply, where the earlier cache entry ended) and the final message.
 */
function markCache(messages: ApiMessage[]): void {
  markLast(messages[messages.length - 1]);
  for (let i = messages.length - 2; i >= 1; i--) {
    if (messages[i]?.role === 'assistant') {
      markLast(messages[i - 1]);
      return;
    }
  }
}

export interface AnthropicBuild {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Json;
}

export interface AnthropicOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Send `Authorization: Bearer` (a `*_AUTH_TOKEN` variable) instead of `x-api-key`. */
  readonly bearer: boolean;
  readonly target: Target;
  readonly model: string;
  /** Explicit cache marks; switched off for the single retry after a service refuses `cache_control`. */
  readonly cacheMarks: boolean;
}

export function anthropicUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
}

export function buildAnthropic(req: ModelRequest, o: AnthropicOptions): AnthropicBuild {
  const claude = isClaudeName(o.model);
  const old = claude && lacksAdaptiveThinking(o.model);
  const messages = toApiMessages(req.messages);
  if (o.cacheMarks) markCache(messages);
  const body: Record<string, unknown> = {
    model: o.model,
    max_tokens:
      req.maxOutputTokens ?? (claude ? (old ? oldClaudeMaxTokens(o.model) : NEW_CLAUDE_MAX_TOKENS) : OTHER_MAX_TOKENS),
    messages,
    stream: true,
  };
  if (req.system !== '') {
    body.system = [
      { type: 'text', text: sanitizeSurrogates(req.system), ...(o.cacheMarks ? { cache_control: CACHE } : {}) },
    ];
  }
  if (req.tools.length > 0) {
    const eager = claude && isAnthropicHost(o.target);
    const tools: Block[] = req.tools.map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.input,
      ...(eager ? { eager_input_streaming: true } : {}),
    }));
    const lastTool = tools[tools.length - 1];
    if (o.cacheMarks && lastTool !== undefined) tools[tools.length - 1] = { ...lastTool, cache_control: CACHE };
    body.tools = tools;
    if (req.parallelToolCalls === false) body.tool_choice = { type: 'auto', disable_parallel_tool_use: true };
    // The last allowed step: the tools stay declared (the cached prefix is unchanged) but may not be called.
    if (req.toolChoice === 'none') body.tool_choice = { type: 'none' };
  }
  const effort = req.effort ?? 'medium';
  const off = effort === 'none';
  const level = effort === 'minimal' ? 'low' : effort;
  if (claude) {
    // Claude has no "none" effort: thinking is turned off instead. Older models take neither field.
    if (!old && off) body.thinking = { type: 'disabled' };
    else if (!old) {
      body.thinking = { type: 'adaptive', ...(req.reasoningSummary === undefined ? {} : { display: 'summarized' }) };
      body.output_config = { effort: level };
    }
  } else {
    // Anthropic-compatible services (DeepSeek, GLM, MiniMax, Kimi): the toggle only; their own effort names via `extra`.
    body.thinking = { type: off ? 'disabled' : 'enabled' };
    if (!off && o.target.host.endsWith('deepseek.com')) body.output_config = { effort: level };
  }
  Object.assign(body, req.extra ?? {});
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'anthropic-version': '2023-06-01',
    ...(o.bearer ? { authorization: `Bearer ${o.apiKey}` } : { 'x-api-key': o.apiKey }),
  };
  // Measured on glm-5.4 (2026-12-22), later calls of a growing conversation that reused the prompt: 4 of 12 without it, 8 of 8 with it.
  if (isZaiHost(o.target) && req.sessionId !== undefined) headers['x-session-id'] = req.sessionId;
  return { url: anthropicUrl(o.baseUrl), headers, body };
}

export function anthropicStopReason(stop: string | undefined): StopReason {
  switch (stop) {
    case 'tool_use':
      return 'tool-use';
    case 'max_tokens':
      return 'length';
    case 'refusal':
      return 'refusal';
    case 'model_context_window_exceeded':
      return 'context-full';
    default:
      return 'end';
  }
}

export interface Decoder {
  /** Events produced by one SSE event. After an `error` or `stop` event the decoder is finished. */
  push(event: SseEvent): Decoded[];
  /** The body ended; a reply that never completed becomes a stream error. */
  finish(): Decoded[];
  /** A service that ignored `stream` answered with one JSON object. Absent when the wire cannot read one. */
  json?(value: unknown): Decoded[];
}

interface Open {
  readonly kind: string;
  block: Block;
  text: string;
  thinking: string;
  signature: string;
  json: string;
}

export function createAnthropicDecoder(): Decoder {
  const open = new Map<number, Open>();
  const parts: AssistantPart[] = [];
  const calls: { readonly id: string; readonly name: string; readonly json: string }[] = [];
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let model: string | undefined;
  let stop: string | undefined;
  let done = false;

  const readUsage = (u: Json): void => {
    // A later `message_delta` may repeat input_tokens as 0; the count never goes down.
    if ('input_tokens' in u) usage.input = Math.max(usage.input, num(u.input_tokens));
    if ('cache_read_input_tokens' in u) usage.cacheRead = num(u.cache_read_input_tokens);
    if ('cache_creation_input_tokens' in u) usage.cacheWrite = num(u.cache_creation_input_tokens);
    if ('output_tokens' in u) usage.output = num(u.output_tokens);
  };

  const complete = (): Decoded[] => {
    done = true;
    const reason = anthropicStopReason(stop);
    const cut = reason === 'length' || reason === 'refusal';
    const out: Decoded[] = [];
    const total: Usage = {
      input: usage.input + usage.cacheRead + usage.cacheWrite,
      output: usage.output,
      cacheRead: usage.cacheRead,
      cacheWrite: usage.cacheWrite,
    };
    for (const c of calls) {
      const args = parseArguments(c.json);
      const invalid = cut ? 'the response was cut off before this call was complete; it was not run' : args.invalid;
      out.push({
        type: 'tool-call',
        id: c.id,
        name: c.name,
        input: args.input,
        ...(invalid === undefined ? {} : { invalid }),
      });
    }
    out.push({ type: 'usage', usage: total });
    out.push({ type: 'stop', reason, message: parts, ...(model === undefined ? {} : { model }) });
    return out;
  };

  const fail = (event: Json): Decoded[] => {
    done = true;
    const err = rec(event.error);
    const code = safeCode(err.type);
    const kind = kindForCode(code, str(err.message) ?? '');
    return [errorEvent(kind)];
  };

  return {
    push(sse) {
      if (done) return [];
      const parsed = safeParse(sse.data);
      if (parsed === undefined) return [];
      switch (parsed.type) {
        case 'message_start': {
          const m = rec(parsed.message);
          model = str(m.model) ?? model;
          readUsage(rec(m.usage));
          return [];
        }
        case 'content_block_start': {
          const index = num(parsed.index);
          const b = { ...rec(parsed.content_block) };
          open.set(index, {
            kind: str(b.type) ?? '',
            block: b,
            text: str(b.text) ?? '',
            thinking: str(b.thinking) ?? '',
            signature: str(b.signature) ?? '',
            json: '',
          });
          return [];
        }
        case 'content_block_delta': {
          const cur = open.get(num(parsed.index));
          const d = rec(parsed.delta);
          if (cur === undefined) return [];
          switch (d.type) {
            case 'text_delta': {
              const t = str(d.text) ?? '';
              cur.text += t;
              return t === '' ? [] : [{ type: 'text', delta: t }];
            }
            case 'thinking_delta': {
              const t = str(d.thinking) ?? '';
              cur.thinking += t;
              return t === '' ? [] : [{ type: 'thought', delta: t }];
            }
            case 'signature_delta':
              cur.signature += str(d.signature) ?? '';
              return [];
            case 'input_json_delta':
              cur.json += str(d.partial_json) ?? '';
              return [];
            default:
              return [];
          }
        }
        case 'content_block_stop': {
          const index = num(parsed.index);
          const cur = open.get(index);
          if (cur === undefined) return [];
          open.delete(index);
          if (cur.kind === 'text') {
            if (cur.text !== '') parts.push({ type: 'text', text: cur.text });
          } else if (cur.kind === 'thinking') {
            parts.push({
              type: 'native',
              wire: 'anthropic-messages',
              value: { type: 'thinking', thinking: cur.thinking, signature: cur.signature },
            });
          } else if (cur.kind === 'tool_use') {
            const id = str(cur.block.id) ?? `call_${calls.length}`;
            const name = str(cur.block.name) ?? '';
            // A call that arrived whole in the start event (no input_json_delta) keeps that input.
            const json = cur.json !== '' ? cur.json : JSON.stringify(cur.block.input ?? {});
            calls.push({ id, name, json });
            parts.push({ type: 'tool-call', id, name, input: parseArguments(json).input });
          } else {
            parts.push({ type: 'native', wire: 'anthropic-messages', value: cur.block });
          }
          return [];
        }
        case 'message_delta': {
          const d = rec(parsed.delta);
          stop = str(d.stop_reason) ?? stop;
          readUsage(rec(parsed.usage));
          return [];
        }
        case 'message_stop':
          if (stop !== undefined) return complete();
          done = true;
          return [errorEvent('stream')];
        case 'error':
          return fail(parsed);
        default:
          return [];
      }
    },
    finish() {
      if (done) return [];
      // A stream that stopped after message_delta but before message_stop still has its reason.
      if (stop !== undefined) return complete();
      done = true;
      return [errorEvent('stream')];
    },
  };
}

function safeParse(data: string): ({ type: string } & Json) | undefined {
  try {
    const v: unknown = JSON.parse(data);
    return isRecord(v) && typeof v.type === 'string' ? (v as { type: string } & Json) : undefined;
  } catch {
    return undefined;
  }
}
