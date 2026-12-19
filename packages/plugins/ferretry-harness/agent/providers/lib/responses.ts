// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/providers.py (Responses.body, digest, sendable, UNSENT_ID, read_stream) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript over Ferretry's neutral message list; HTTP SSE only (no WebSocket mode, no ChatGPT sign-in route).
import type { Decoder } from './anthropic.ts';
import { errorEvent, type Decoded, kindForCode } from './errors.ts';
import { arr, isRecord, num, parseArguments, rec, str, type Json } from './json.ts';
import { sanitizeSurrogates } from './quirks.ts';
import type { SseEvent } from './sse.ts';
import type { AssistantPart, Effort, ModelRequest, StopReason, Usage } from '../../../contract/index.ts';

type Item = Record<string, unknown>;

export interface ResponsesOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

export interface ResponsesBuild {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Json;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** OpenAI's effort names; `max` is its `xhigh`. */
export const responsesEffort = (e: Effort): string => (e === 'max' ? 'xhigh' : e);

/**
 * Output items go back WITHOUT their ids: with `store: false` nothing refers to them, and an upstream that pools
 * connections rejects an id minted on another connection (Freehand measured 2 of 6 replays failing, 0 of 6 without ids).
 * A reasoning item verifies only by its encrypted content, so one without it stays in the journal and never goes out.
 */
function nativeItem(value: unknown): Item | undefined {
  if (!isRecord(value)) return undefined;
  const { id: _id, ...rest } = value;
  if (rest.type === 'reasoning' && !rest.encrypted_content) return undefined;
  return rest;
}

export function toInput(messages: ModelRequest['messages']): Item[] {
  const out: Item[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const parts = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : m.content;
      out.push({
        type: 'message',
        role: 'user',
        content: parts.map(p =>
          p.type === 'text'
            ? { type: 'input_text', text: sanitizeSurrogates(p.text) }
            : { type: 'input_image', image_url: `data:${p.mediaType};base64,${p.data}` },
        ),
      });
    } else if (m.role === 'assistant') {
      let text = '';
      const flush = (): void => {
        if (text !== '')
          out.push({
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: sanitizeSurrogates(text) }],
          });
        text = '';
      };
      for (const p of m.parts) {
        if (p.type === 'text') text += p.text;
        else if (p.type === 'tool-call') {
          flush();
          out.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: JSON.stringify(p.input ?? {}) });
        } else if (p.wire === 'openai-responses') {
          const item = nativeItem(p.value);
          if (item !== undefined) {
            flush();
            out.push(item);
          }
        }
      }
      flush();
    } else {
      out.push({ type: 'function_call_output', call_id: m.callId, output: sanitizeSurrogates(m.text) });
    }
  }
  return out;
}

export function buildResponses(req: ModelRequest, o: ResponsesOptions): ResponsesBuild {
  const reasoning: Record<string, unknown> = { effort: responsesEffort(req.effort ?? 'medium') };
  if (req.reasoningSummary !== undefined) reasoning.summary = req.reasoningSummary;
  const body: Record<string, unknown> = {
    model: o.model,
    instructions: sanitizeSurrogates(req.system),
    input: toInput(req.messages),
    tools: req.tools.map(t => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.input,
      strict: false,
    })),
    parallel_tool_calls: req.parallelToolCalls ?? true,
    reasoning,
    store: false,
    include: ['reasoning.encrypted_content'],
    stream: true,
  };
  if (req.toolChoice === 'none') body.tool_choice = 'none';
  if (req.sessionId !== undefined) body.prompt_cache_key = req.sessionId;
  if (req.maxOutputTokens !== undefined) body.max_output_tokens = req.maxOutputTokens;
  Object.assign(body, req.extra ?? {});
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: `Bearer ${o.apiKey}`,
  };
  // Session affinity: without it a call can land on another cache (Freehand: 0 of 4 hit an 8K prefix, 98% with the header).
  if (req.sessionId !== undefined && UUID.test(req.sessionId)) headers.session_id = req.sessionId;
  return { url: `${o.baseUrl.replace(/\/+$/, '')}/responses`, headers, body };
}

export function responsesUsage(u: Json): Usage {
  const inDetails = rec(u.input_tokens_details);
  const reasoning = num(rec(u.output_tokens_details).reasoning_tokens);
  return {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(inDetails.cached_tokens),
    cacheWrite: num(inDetails.cache_write_tokens),
    ...(reasoning > 0 ? { reasoning } : {}),
  };
}

function failure(err: Json | undefined): Decoded {
  const e = err ?? {};
  return errorEvent(kindForCode(str(e.code) ?? str(e.type), str(e.message) ?? ''));
}

export function createResponsesDecoder(): Decoder {
  const items = new Map<number, Item>();
  let done = false;

  const complete = (final: Json): Decoded[] => {
    done = true;
    const ordered =
      items.size > 0
        ? [...items.entries()].sort((a, b) => a[0] - b[0]).map(([, it]) => it)
        : arr(final.output).filter(isRecord);
    const parts: AssistantPart[] = [];
    const calls: { id: string; name: string; args: string }[] = [];
    let refused = false;
    for (const it of ordered) {
      switch (it.type) {
        case 'reasoning':
          if (it.encrypted_content) parts.push({ type: 'native', wire: 'openai-responses', value: it });
          break;
        case 'message': {
          let text = '';
          for (const c of arr(it.content)) {
            const part = rec(c);
            if (part.type === 'output_text') text += str(part.text) ?? '';
            else if (part.type === 'refusal') refused = true;
          }
          if (text !== '') parts.push({ type: 'text', text });
          break;
        }
        case 'function_call': {
          const id = str(it.call_id) ?? str(it.id) ?? `call_${calls.length}`;
          const name = str(it.name) ?? '';
          const args = str(it.arguments) ?? '';
          calls.push({ id, name, args });
          parts.push({ type: 'tool-call', id, name, input: parseArguments(args).input });
          break;
        }
        default:
          parts.push({ type: 'native', wire: 'openai-responses', value: it });
      }
    }
    const incomplete = final.status === 'incomplete';
    const why = str(rec(final.incomplete_details).reason);
    const cut = incomplete && why === 'max_output_tokens';
    const reason: StopReason =
      refused || (incomplete && why === 'content_filter')
        ? 'refusal'
        : cut
          ? 'length'
          : calls.length > 0
            ? 'tool-use'
            : 'end';
    const out: Decoded[] = [];
    for (const c of calls) {
      const args = parseArguments(c.args);
      const invalid = cut ? 'the response was cut off before this call was complete; it was not run' : args.invalid;
      out.push({
        type: 'tool-call',
        id: c.id,
        name: c.name,
        input: args.input,
        ...(invalid === undefined ? {} : { invalid }),
      });
    }
    if (isRecord(final.usage)) out.push({ type: 'usage', usage: responsesUsage(final.usage) });
    const model = str(final.model);
    out.push({ type: 'stop', reason, message: parts, ...(model === undefined ? {} : { model }) });
    return out;
  };

  return {
    push(sse: SseEvent) {
      if (done) return [];
      if (sse.data.trim() === '[DONE]') return [];
      let d: Json;
      try {
        const v: unknown = JSON.parse(sse.data);
        if (!isRecord(v)) return [];
        d = v;
      } catch {
        return [];
      }
      const kind = str(d.type) ?? sse.event ?? '';
      switch (kind) {
        case 'response.output_text.delta': {
          const t = str(d.delta) ?? '';
          return t === '' ? [] : [{ type: 'text', delta: t }];
        }
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta': {
          const t = str(d.delta) ?? '';
          return t === '' ? [] : [{ type: 'thought', delta: t }];
        }
        case 'response.output_item.done':
          if (isRecord(d.item))
            items.set(typeof d.output_index === 'number' ? d.output_index : items.size, { ...d.item });
          return [];
        case 'response.completed':
        case 'response.incomplete':
          return complete(rec(d.response));
        case 'response.failed':
          done = true;
          return [failure(rec(rec(d.response).error))];
        case 'error':
          done = true;
          return [failure(isRecord(d.error) ? d.error : d)];
        default:
          return [];
      }
    },
    finish() {
      return done ? [] : [errorEvent('stream')];
    },
    json(value) {
      if (done || !isRecord(value)) return [errorEvent('stream')];
      if (value.error !== undefined && value.error !== null) return [failure(rec(value.error))];
      if (value.status !== 'completed' && value.status !== 'incomplete') return [errorEvent('stream')];
      const out: Decoded[] = [];
      for (const it of arr(value.output)) {
        if (!isRecord(it)) continue;
        if (it.type === 'message') {
          const t = arr(it.content)
            .map(c => (rec(c).type === 'output_text' ? (str(rec(c).text) ?? '') : ''))
            .join('');
          if (t !== '') out.push({ type: 'text', delta: t });
        }
      }
      return [...out, ...complete(value)];
    },
  };
}
