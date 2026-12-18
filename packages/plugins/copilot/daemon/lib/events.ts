import type { TranscriptEntry, TurnUsage } from '@ferretry/core-ferrets/contract';
import { instantFromEpochMs, type JsonValue } from '@ferretry/std';
import { z } from 'zod';

/**
 * Copilot's `session-state/<id>/events.jsonl`: one JSON event per line, `{ id, type, timestamp, data }`.
 *
 * The line schema is not published by GitHub, so this reads the documented-by-observation event names tolerantly: a line it
 * cannot place is skipped, never guessed into a record, and a half-written last line (the file is being appended) is ignored.
 * Every event type read here is pinned by `tests/fixtures/events.jsonl`; a real capture replaces that file (declared GAP).
 */
const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const count = z.number().finite().nonnegative();
const line = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  timestamp: z.string().refine(value => Number.isFinite(Date.parse(value))),
  data: z.record(z.string(), z.unknown()).default({}),
});
type EventLine = z.infer<typeof line>;

/** The events of one file, in order. A line that is not a complete, well-shaped event is left out. */
export function decodeEvents(source: string): readonly EventLine[] {
  const events: EventLine[] = [];
  const seen = new Set<string>();
  for (const raw of source.split('\n')) {
    if (raw.trim() === '') continue;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      continue;
    }
    const parsed = line.safeParse(json);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    events.push(parsed.data);
  }
  return events;
}

const at = (event: EventLine) => instantFromEpochMs(Date.parse(event.timestamp));

const resultText = (result: unknown): string => {
  if (typeof result === 'string') return result;
  if (typeof result !== 'object' || result === null) return '';
  const body = result as { content?: unknown; detailedContent?: unknown };
  return text(body.content) ?? text(body.detailedContent) ?? '';
};

/** What a person would read: user and assistant messages, and each tool call's result. Streaming deltas are not entries. */
export function eventEntries(events: readonly EventLine[]): readonly TranscriptEntry[] {
  return events.flatMap((event): TranscriptEntry[] => {
    const data = event.data;
    if (event.type === 'user.message')
      return [{ id: event.id, role: 'user', at: at(event), text: text(data.content) ?? '' }];
    if (event.type === 'assistant.message') {
      const requests = Array.isArray(data.toolRequests) ? data.toolRequests : [];
      const calls = requests.flatMap(request =>
        typeof request === 'object' &&
        request !== null &&
        typeof (request as { toolCallId?: unknown }).toolCallId === 'string'
          ? [(request as { toolCallId: string }).toolCallId]
          : [],
      );
      return [
        {
          id: event.id,
          role: 'assistant',
          at: at(event),
          text: text(data.content) ?? '',
          ...(calls.length === 0 ? {} : { tools: { calls } }),
        },
      ];
    }
    if (event.type === 'tool.execution_complete') {
      const call = text(data.toolCallId);
      if (call === undefined) return [];
      return [
        {
          id: event.id,
          role: 'tool',
          at: at(event),
          text: resultText(data.result),
          tools: { results: [call] },
          data: {
            ...(text(data.toolName) === undefined ? {} : { name: text(data.toolName) }),
            success: data.success !== false,
          } as JsonValue,
        },
      ];
    }
    if (event.type === 'session.error')
      return [{ id: event.id, role: 'system', at: at(event), data: { error: text(data.message) ?? 'error' } }];
    return [];
  });
}

/** The record of a `session.usage_record` event (the pinned 1.0.121), or `undefined` when it carries none. */
const usageRecord = (event: EventLine): Record<string, unknown> | undefined => {
  const usage = event.data.usage;
  return typeof usage === 'object' && usage !== null && !Array.isArray(usage)
    ? (usage as Record<string, unknown>)
    : undefined;
};

/** One model call's figures as Copilot reported them: `inputTokens` still INCLUDES the cache counts. */
interface Reported {
  readonly older: boolean;
  readonly at: TurnUsage['at'];
  readonly model: string | undefined;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number | undefined;
  readonly cacheWrite: number | undefined;
}

/** One event as a model call, or `undefined` when it is not a usage event or its figures are not well-formed. */
const reported = (event: EventLine): Reported | undefined => {
  const older = event.type === 'assistant.usage';
  const data = older ? event.data : event.type === 'session.usage_record' ? usageRecord(event) : undefined;
  if (data === undefined) return undefined;
  const input = count.safeParse(data.inputTokens);
  const output = count.safeParse(data.outputTokens);
  if (!input.success || !output.success) return undefined;
  const cacheRead = count.safeParse(data.cacheReadTokens);
  const cacheWrite = count.safeParse(data.cacheWriteTokens);
  return {
    older,
    at: at(event),
    model: text(data.model),
    input: input.data,
    output: output.data,
    cacheRead: cacheRead.success ? cacheRead.data : undefined,
    cacheWrite: cacheWrite.success ? cacheWrite.data : undefined,
  };
};

const fingerprint = (call: Reported) =>
  JSON.stringify([call.model, call.input, call.output, call.cacheRead, call.cacheWrite]);

/**
 * One turn per model call: the tokens the model reported for it. The pinned 1.0.121 writes each call as a
 * `session.usage_record` event with the figures under `data.usage` (measured: `tests/fixtures/events-1.0.121-usage.jsonl`,
 * and no `assistant.usage` event at all); an `assistant.usage` event carries them in `data` itself, and a session resumed
 * across a CLI upgrade holds both. Every record is validated on its own, so a malformed one is skipped without hiding the
 * others, and an older event matching a new record of the same model and figures is that same call, counted once.
 *
 * Copilot's `inputTokens` INCLUDES the cache counts (vendor doc: copilot-sdk `docs/features/usage-and-billing.md`, "Per-call
 * token counts"), while Ferretry's `inputTokens` is the UNCACHED input only (cache read and write are separate counts), so
 * the cached tokens are subtracted here, never below zero.
 */
export function eventUsage(events: readonly EventLine[]): readonly TurnUsage[] {
  const calls = events.flatMap(event => reported(event) ?? []);
  const unmatched = new Map<string, number>();
  for (const call of calls)
    if (!call.older) unmatched.set(fingerprint(call), (unmatched.get(fingerprint(call)) ?? 0) + 1);
  const turns: TurnUsage[] = [];
  for (const call of calls) {
    if (call.older) {
      const key = fingerprint(call);
      const remaining = unmatched.get(key) ?? 0;
      if (remaining > 0) {
        unmatched.set(key, remaining - 1);
        continue;
      }
    }
    turns.push({
      turn: turns.length + 1,
      at: call.at,
      ...(call.model === undefined ? {} : { model: call.model }),
      inputTokens: Math.max(0, call.input - (call.cacheRead ?? 0) - (call.cacheWrite ?? 0)),
      outputTokens: call.output,
      ...(call.cacheRead === undefined ? {} : { cacheReadTokens: call.cacheRead }),
      ...(call.cacheWrite === undefined ? {} : { cacheWriteTokens: call.cacheWrite }),
    });
  }
  return turns;
}

/** The folder a `session.start` event says the session ran in, for the conversation listing. */
export function eventSession(
  events: readonly EventLine[],
): { folder?: string; title?: string; updatedAt: number } | undefined {
  const last = events.at(-1);
  if (last === undefined) return undefined;
  const start = events.find(event => event.type === 'session.start');
  const context = start?.data.context;
  const folder = typeof context === 'object' && context !== null ? text((context as { cwd?: unknown }).cwd) : undefined;
  const title = events.findLast(event => event.type === 'session.title_changed');
  return {
    ...(folder === undefined ? {} : { folder }),
    ...(text(title?.data.title) === undefined ? {} : { title: text(title?.data.title) }),
    updatedAt: Date.parse(last.timestamp),
  };
}

/** An event that closes a reply block: whatever deltas came before it are in the transcript now (or will never be). */
const BLOCK_ENDS: ReadonlySet<string> = new Set([
  'user.message',
  'assistant.message',
  'tool.execution_start',
  'tool.execution_complete',
  'session.error',
]);

/**
 * The events of a file's last window. A window that starts inside the file begins mid-line, so its first line is dropped
 * whole rather than trusted; `whole` says the window is the whole file.
 */
export function decodeTail(window: string, whole: boolean): readonly EventLine[] {
  if (whole) return decodeEvents(window);
  const cut = window.indexOf('\n');
  return cut === -1 ? [] : decodeEvents(window.slice(cut + 1));
}

/**
 * The assistant reply being written right now: the `assistant.message_delta` pieces after the last event that closed a block,
 * joined in order, with the first delta's event id (stable while the block grows). `undefined` when there are none, or when the
 * last block already ended in its final `assistant.message`. `whole: false` means the events are only a window of the file, so
 * a run with no block end before it in the window may have started earlier: its id and head are unknown, and it is not guessed.
 */
export function replyDraft(
  events: readonly EventLine[],
  whole: boolean,
): { readonly id: string; readonly text: string } | undefined {
  let proved = whole;
  let id: string | undefined;
  let started = false;
  let pieces: string[] = [];
  for (const event of events) {
    if (BLOCK_ENDS.has(event.type)) {
      proved = true;
      id = undefined;
      started = false;
      pieces = [];
      continue;
    }
    const piece = event.type === 'assistant.message_delta' ? text(event.data.deltaContent) : undefined;
    if (piece === undefined || piece === '') continue;
    if (id === undefined) {
      id = event.id;
      started = proved;
    }
    pieces.push(piece);
  }
  return id === undefined || !started ? undefined : { id, text: pieces.join('') };
}
