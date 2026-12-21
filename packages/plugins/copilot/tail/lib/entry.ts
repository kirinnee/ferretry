import type { SendProof, UnifiedRecord, UsageValue } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, type Instant } from '@ferretry/std';
import { EventLineSchema, reported } from '../../daemon/lib/events.ts';

/** What one line of `events.jsonl` says: its records and proofs, the turn if it begins one, the usage it reports. */
export interface Interpreted {
  readonly records: readonly UnifiedRecord[];
  readonly proofs: readonly SendProof[];
  readonly working?: true;
  readonly usage?: UsageValue;
  readonly at: Instant;
}

/**
 * Event types this reader knows and sets aside ON PURPOSE (no record, no count): the start of the session (its folder), a new title, a
 * streamed piece of a reply (the cursor holds no text, so a draft cannot be built across reads; the whole reply is the
 * `assistant.message` that follows), the start of a tool (the call is the request, the result its completion).
 * Every other type this reader does not read is COUNTED by the caller.
 */
const KNOWN_IGNORED: ReadonlySet<string> = new Set([
  'session.start',
  'session.title_changed',
  'assistant.message_delta',
  'tool.execution_start',
]);

const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The words of a tool's result: a string, or the `content` (else `detailedContent`) of an object. */
function resultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (typeof result !== 'object' || result === null) return '';
  const body = result as { content?: unknown; detailedContent?: unknown };
  return asString(body.content) ?? asString(body.detailedContent) ?? '';
}

/** The tool calls an `assistant.message` asks for: each needs a call id. */
function callRecords(id: string, requests: unknown, at: Instant): readonly UnifiedRecord[] {
  if (!Array.isArray(requests)) return [];
  return requests.flatMap((request): UnifiedRecord[] => {
    if (typeof request !== 'object' || request === null) return [];
    const { toolCallId, name, arguments: args } = request as Record<string, unknown>;
    const call = asString(toolCallId);
    if (call === undefined) return [];
    return [
      {
        recordId: `${id}:${call}`,
        kind: 'tool-call',
        tool: { name: asString(name) ?? 'tool', id: call },
        ...(args === undefined ? {} : { text: JSON.stringify(args) }),
        at,
      },
    ];
  });
}

/**
 * The line as records, proofs and what it says of the turn and the usage. `undefined` for a line this reader cannot read (not a
 * JSON object of the event shape, an event type it does not know, or one missing what its record needs): the caller counts it.
 * `{ ignored: true }` is a line that was read and left out on purpose.
 */
export function interpretEvent(raw: unknown): Interpreted | { readonly ignored: true } | undefined {
  const parsed = EventLineSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { id, type, data } = parsed.data;
  const at = instantFromEpochMs(Date.parse(parsed.data.timestamp));
  if (KNOWN_IGNORED.has(type)) return { ignored: true };
  switch (type) {
    case 'user.message': {
      const text = asString(data.content);
      if (text === undefined) return undefined;
      // A typed send has no id of ours in the file: the user event's own id is what proves it arrived.
      return {
        records: [{ recordId: id, kind: 'user', text, at }],
        proofs: [{ key: id, recordId: id, via: 'transcript' }],
        working: true,
        at,
      };
    }
    case 'assistant.message': {
      const content = data.content === undefined ? '' : asString(data.content);
      if (content === undefined) return undefined;
      return {
        records: [
          ...(content === '' ? [] : [{ recordId: id, kind: 'assistant-text' as const, text: content, at }]),
          ...callRecords(id, data.toolRequests, at),
        ],
        proofs: [],
        working: true,
        at,
      };
    }
    case 'tool.execution_complete': {
      const call = asString(data.toolCallId);
      if (call === undefined) return undefined;
      return {
        records: [
          {
            recordId: id,
            kind: 'tool-result',
            text: resultText(data.result),
            tool: { name: asString(data.toolName) ?? 'tool', id: call },
            at,
          },
        ],
        proofs: [],
        working: true,
        at,
      };
    }
    case 'session.error': {
      // The harness's own failure (a rate limit, a refused request): its words, keyed by the event. No words: set aside.
      const message = asString(data.message);
      if (message === undefined || message === '') return { ignored: true };
      return { records: [{ recordId: id, kind: 'error', text: message, at }], proofs: [], at };
    }
    case 'assistant.usage':
    case 'session.usage_record': {
      const call = reported(parsed.data);
      if (call === undefined) return undefined;
      return {
        records: [],
        proofs: [],
        usage: { inputTokens: call.inputTokens, outputTokens: call.outputTokens, at },
        at,
      };
    }
    default:
      return undefined;
  }
}
