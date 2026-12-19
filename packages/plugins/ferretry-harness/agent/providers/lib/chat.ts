// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/providers.py (Chat.body, read_stream, from_json, usage, _merge_stream_list, _chat_mark_anthropic_cache) and anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/provider/transform.ts (mistral ids, empty assistant messages) — MIT, Copyright (c) Microsoft Corporation. / Copyright (c) 2025 opencode. Changes: TypeScript; the transcript is Ferretry's neutral message list, not provider-native items.
import { createHash } from 'node:crypto';
import type { Decoder } from './anthropic.ts';
import { errorEvent, type Decoded, kindForCode } from './errors.ts';
import { arr, isRecord, num, parseArguments, rec, str, type Json } from './json.ts';
import {
  chatEffortFields,
  chatSendsReasoning,
  isClaudeName,
  isMistral,
  isOpenRouter,
  mistralId,
  sanitizeSurrogates,
  usesCompletionTokens,
  type Target,
} from './quirks.ts';
import type { SseEvent } from './sse.ts';
import type { AssistantPart, ModelMessage, ModelRequest, StopReason, Usage } from '../../../contract/index.ts';

type Msg = Record<string, unknown>;

const REASONING_FIELDS = ['reasoning_content', 'reasoning', 'reasoning_details'] as const;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

export interface ChatOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly target: Target;
  readonly model: string;
  /** `stream_options.include_usage`; switched off for the single retry after a service refuses it. */
  readonly streamOptions: boolean;
}

export interface ChatBuild {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Json;
}

function reasoningOf(parts: readonly AssistantPart[]): Msg {
  const out: Msg = {};
  for (const p of parts) {
    if (p.type !== 'native' || p.wire !== 'openai-chat' || !isRecord(p.value)) continue;
    for (const k of REASONING_FIELDS) if (p.value[k] !== undefined) out[k] = p.value[k];
  }
  return out;
}

/** OpenRouter forwards Anthropic `cache_control` breakpoints on `anthropic/*` models: first and last message. */
function markAnthropicCache(messages: Msg[]): Msg[] {
  const out = messages.map(m => ({ ...m }));
  const targets = out.length > 1 ? [0, out.length - 1] : [0];
  for (const i of targets) {
    const m = out[i];
    if (m === undefined) continue;
    const c = m.content;
    if (typeof c === 'string' && c !== '') {
      m.content = [{ type: 'text', text: c, cache_control: { type: 'ephemeral' } }];
    } else if (Array.isArray(c) && c.length > 0) {
      const last: unknown = c[c.length - 1];
      if (isRecord(last) && !('cache_control' in last))
        m.content = [...c.slice(0, -1), { ...last, cache_control: { type: 'ephemeral' } }];
    }
  }
  return out;
}

export function toChatMessages(req: ModelRequest, target: Target): Msg[] {
  const hasDetails = req.messages.some(m => m.role === 'assistant' && 'reasoning_details' in reasoningOf(m.parts));
  const { send, fillEmpty } = chatSendsReasoning(target, hasDetails);
  const mistral = isMistral(target);
  const ids = new Map<string, string>();
  const id = (raw: string): string => (mistral ? mistralId(raw, ids, sha) : raw);
  const out: Msg[] = [];
  if (req.system !== '') out.push({ role: 'system', content: sanitizeSurrogates(req.system) });
  const lastRole = (): string | undefined => out[out.length - 1]?.role as string | undefined;
  for (const m of req.messages as readonly ModelMessage[]) {
    if (m.role === 'user') {
      if (mistral && lastRole() === 'tool') out.push({ role: 'assistant', content: 'Done.' });
      if (typeof m.content === 'string') out.push({ role: 'user', content: sanitizeSurrogates(m.content) });
      else if (m.content.every(p => p.type === 'text')) {
        out.push({
          role: 'user',
          content: sanitizeSurrogates(m.content.map(p => (p.type === 'text' ? p.text : '')).join('')),
        });
      } else {
        out.push({
          role: 'user',
          content: m.content.map(p =>
            p.type === 'text'
              ? { type: 'text', text: sanitizeSurrogates(p.text) }
              : { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } },
          ),
        });
      }
    } else if (m.role === 'assistant') {
      const text = m.parts.map(p => (p.type === 'text' ? p.text : '')).join('');
      const calls = m.parts.filter((p): p is Extract<AssistantPart, { type: 'tool-call' }> => p.type === 'tool-call');
      const reasoning = send ? reasoningOf(m.parts) : {};
      const hasReasoning = REASONING_FIELDS.some(k => reasoning[k] !== undefined && reasoning[k] !== '');
      // Nothing to send (a cut-off reply): most APIs reject an empty assistant message.
      if (text === '' && calls.length === 0 && !hasReasoning) continue;
      const msg: Msg = { role: 'assistant', content: sanitizeSurrogates(text), ...reasoning };
      if (calls.length > 0) {
        msg.tool_calls = calls.map(c => ({
          ...(c.native ?? {}),
          id: id(c.id),
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
        }));
        if (send && fillEmpty && msg.reasoning_content === undefined)
          msg.reasoning_content = typeof msg.reasoning === 'string' ? msg.reasoning : '';
      }
      out.push(msg);
    } else {
      out.push({ role: 'tool', tool_call_id: id(m.callId), content: sanitizeSurrogates(m.text) });
    }
  }
  return isOpenRouter(target) && (target.raw.includes('anthropic/') || isClaudeName(target.slug))
    ? markAnthropicCache(out)
    : out;
}

export function buildChat(req: ModelRequest, o: ChatOptions): ChatBuild {
  const body: Record<string, unknown> = {
    model: o.model,
    messages: toChatMessages(req, o.target),
    stream: true,
  };
  if (req.tools.length > 0) {
    body.tools = req.tools.map(t => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.input },
    }));
    if (req.parallelToolCalls === false) body.parallel_tool_calls = false;
    if (req.toolChoice === 'none') body.tool_choice = 'none';
  }
  if (o.streamOptions) body.stream_options = { include_usage: true };
  if (req.maxOutputTokens !== undefined)
    body[usesCompletionTokens(o.target) ? 'max_completion_tokens' : 'max_tokens'] = req.maxOutputTokens;
  Object.assign(body, chatEffortFields(req.effort, o.target));
  Object.assign(body, req.extra ?? {});
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: `Bearer ${o.apiKey}`,
  };
  if (isOpenRouter(o.target) && req.sessionId !== undefined) headers['x-session-id'] = req.sessionId;
  return { url: `${o.baseUrl.replace(/\/+$/, '')}/chat/completions`, headers, body };
}

export function chatUsage(u: Json): Usage {
  const details = rec(u.prompt_tokens_details);
  const reasoning = num(rec(u.completion_tokens_details).reasoning_tokens);
  return {
    input: num(u.prompt_tokens),
    output: num(u.completion_tokens),
    cacheRead: num(details.cached_tokens) || num(u.prompt_cache_hit_tokens),
    cacheWrite: num(details.cache_write_tokens),
    ...(reasoning > 0 ? { reasoning } : {}),
    ...(typeof u.cost === 'number' && Number.isFinite(u.cost) ? { costUsd: u.cost } : {}),
  };
}

/** Streamed indexed dicts (OpenRouter `reasoning_details`) accumulate by index and type. */
export function mergeStreamList(acc: Msg[], incoming: unknown): void {
  for (const item of arr(incoming)) {
    if (!isRecord(item)) continue;
    const idx = item.index;
    const cur = typeof idx === 'number' ? acc[idx] : undefined;
    if (cur !== undefined && cur.type === item.type) {
      for (const [k, v] of Object.entries(item)) {
        if ((k === 'text' || k === 'summary' || k === 'data' || k === 'signature') && typeof v === 'string')
          cur[k] = `${typeof cur[k] === 'string' ? cur[k] : ''}${v}`;
        else if (v !== null && v !== undefined) cur[k] = v;
      }
    } else acc.push({ ...item });
  }
}

function stopFor(finish: string | undefined, hasCalls: boolean, refused: boolean): StopReason {
  if (refused || finish === 'content_filter') return 'refusal';
  if (finish === 'length') return 'length';
  if (finish === 'tool_calls' || hasCalls) return 'tool-use';
  return 'end';
}

interface Slot {
  id: string | undefined;
  name: string;
  args: string;
  native: Record<string, unknown>;
}

export function createChatDecoder(): Decoder {
  let content = '';
  let reasoning = '';
  let model: string | undefined;
  let finish: string | undefined;
  let usage: Json | undefined;
  let refused = false;
  let done = false;
  const details: Msg[] = [];
  const slots = new Map<number, Slot>();
  let lastIndex: number | undefined;

  const complete = (): Decoded[] => {
    done = true;
    const parts: AssistantPart[] = [];
    const out: Decoded[] = [];
    if (reasoning !== '' || details.length > 0) {
      parts.push({
        type: 'native',
        wire: 'openai-chat',
        value: {
          ...(reasoning === '' ? {} : { reasoning_content: reasoning }),
          ...(details.length > 0 ? { reasoning_details: details } : {}),
        },
      });
    }
    if (content !== '') parts.push({ type: 'text', text: content });
    const cut = finish === 'length';
    [...slots.entries()]
      .sort((a, b) => a[0] - b[0])
      .forEach(([, s], n) => {
        const callId = s.id ?? `call_${n}`;
        const args = parseArguments(s.args);
        const invalid = cut ? 'the response was cut off before this call was complete; it was not run' : args.invalid;
        parts.push({
          type: 'tool-call',
          id: callId,
          name: s.name,
          input: args.input,
          ...(Object.keys(s.native).length > 0 ? { native: s.native } : {}),
        });
        out.push({
          type: 'tool-call',
          id: callId,
          name: s.name,
          input: args.input,
          ...(invalid === undefined ? {} : { invalid }),
        });
      });
    if (usage !== undefined) out.push({ type: 'usage', usage: chatUsage(usage) });
    out.push({
      type: 'stop',
      reason: stopFor(finish, slots.size > 0, refused),
      message: parts,
      ...(model === undefined ? {} : { model }),
    });
    return out;
  };

  return {
    push(sse: SseEvent) {
      if (done) return [];
      if (sse.data.trim() === '[DONE]') {
        if (finish !== undefined || slots.size > 0 || content !== '' || reasoning !== '') return complete();
        done = true;
        return [errorEvent('stream')];
      }
      let chunk: Json;
      try {
        const v: unknown = JSON.parse(sse.data);
        if (!isRecord(v)) return [];
        chunk = v;
      } catch {
        return [];
      }
      if (chunk.error !== undefined && chunk.error !== null) {
        done = true;
        const err = isRecord(chunk.error) ? chunk.error : {};
        return [errorEvent(kindForCode(str(err.code) ?? str(err.type), str(err.message) ?? ''))];
      }
      model = str(chunk.model) ?? model;
      if (isRecord(chunk.usage)) usage = chunk.usage;
      const out: Decoded[] = [];
      for (const choice of arr(chunk.choices)) {
        const c = rec(choice);
        const delta = rec(c.delta);
        refused = refused || Boolean(delta.refusal);
        if (delta.reasoning_details !== undefined) mergeStreamList(details, delta.reasoning_details);
        const piece = str(delta.reasoning_content) || str(delta.reasoning);
        if (piece) {
          reasoning += piece;
          out.push({ type: 'thought', delta: piece });
        }
        const text = str(delta.content);
        if (text) {
          content += text;
          out.push({ type: 'text', delta: text });
        }
        for (const tc of arr(delta.tool_calls)) {
          const t = rec(tc);
          // No index: the delta continues the last open call (so its arguments are not split) unless it opens a new one with its own id.
          const last = lastIndex === undefined ? undefined : slots.get(lastIndex);
          const continues = last !== undefined && (str(t.id) === undefined || str(t.id) === last.id);
          const index =
            typeof t.index === 'number' ? t.index : continues && lastIndex !== undefined ? lastIndex : slots.size;
          lastIndex = index;
          const slot = slots.get(index) ?? { id: undefined, name: '', args: '', native: {} };
          slot.id = str(t.id) ?? slot.id;
          const fn = rec(t.function);
          slot.name += str(fn.name) ?? '';
          slot.args += str(fn.arguments) ?? '';
          // Keep vendor tool-call fields (Gemini `extra_content.google.thought_signature`).
          for (const [k, v] of Object.entries(t)) {
            if (k === 'index' || k === 'id' || k === 'type' || k === 'function' || v === null || v === undefined)
              continue;
            const prev = slot.native[k];
            slot.native[k] = isRecord(v) && isRecord(prev) ? { ...prev, ...v } : v;
          }
          slots.set(index, slot);
        }
        finish = str(c.finish_reason) ?? finish;
      }
      return out;
    },
    finish() {
      if (done) return [];
      // Some services close after the last chunk without [DONE]: a finish reason is enough.
      if (finish !== undefined) return complete();
      done = true;
      return [errorEvent('stream')];
    },
    json(value) {
      if (done || !isRecord(value)) return [errorEvent('stream')];
      if (value.error !== undefined && value.error !== null) {
        const err = isRecord(value.error) ? value.error : {};
        return [errorEvent(kindForCode(str(err.code) ?? str(err.type), str(err.message) ?? ''))];
      }
      const choice = rec(arr(value.choices)[0]);
      const msg = rec(choice.message);
      const fin = str(choice.finish_reason);
      if (fin === undefined) return [errorEvent('stream')];
      model = str(value.model) ?? model;
      finish = fin;
      content = str(msg.content) ?? '';
      reasoning = str(msg.reasoning_content) ?? str(msg.reasoning) ?? '';
      if (Array.isArray(msg.reasoning_details)) mergeStreamList(details, msg.reasoning_details);
      refused = Boolean(msg.refusal);
      if (isRecord(value.usage)) usage = value.usage;
      arr(msg.tool_calls).forEach((tc, n) => {
        const t = rec(tc);
        const fn = rec(t.function);
        const native: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(t))
          if (k !== 'index' && k !== 'id' && k !== 'type' && k !== 'function' && v !== null && v !== undefined)
            native[k] = v;
        slots.set(n, { id: str(t.id), name: str(fn.name) ?? '', args: str(fn.arguments) ?? '', native });
      });
      const out: Decoded[] = [];
      if (reasoning !== '') out.push({ type: 'thought', delta: reasoning });
      if (content !== '') out.push({ type: 'text', delta: content });
      return [...out, ...complete()];
    },
  };
}
