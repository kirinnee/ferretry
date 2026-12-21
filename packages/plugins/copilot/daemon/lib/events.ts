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
export const EventLineSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  timestamp: z.string().refine(value => Number.isFinite(Date.parse(value))),
  data: z.record(z.string(), z.unknown()).default({}),
});
export type EventLine = z.infer<typeof EventLineSchema>;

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
    const parsed = EventLineSchema.safeParse(json);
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

/** One event as a model call's figures, or `undefined` when it is not a usage event or its figures are not well-formed. */
export const reported = (event: EventLine): Omit<TurnUsage, 'turn'> | undefined => {
  const data =
    event.type === 'assistant.usage'
      ? event.data
      : event.type === 'session.usage_record'
        ? usageRecord(event)
        : undefined;
  if (data === undefined) return undefined;
  const input = count.safeParse(data.inputTokens);
  const output = count.safeParse(data.outputTokens);
  if (!input.success || !output.success) return undefined;
  const cacheRead = count.safeParse(data.cacheReadTokens);
  const cacheWrite = count.safeParse(data.cacheWriteTokens);
  const model = text(data.model);
  return {
    at: at(event),
    ...(model === undefined ? {} : { model }),
    inputTokens: Math.max(
      0,
      input.data - (cacheRead.success ? cacheRead.data : 0) - (cacheWrite.success ? cacheWrite.data : 0),
    ),
    outputTokens: output.data,
    ...(cacheRead.success ? { cacheReadTokens: cacheRead.data } : {}),
    ...(cacheWrite.success ? { cacheWriteTokens: cacheWrite.data } : {}),
  };
};

/**
 * One turn per model call: the tokens the model reported for it, in file order. The pinned 1.0.121 writes each call as a
 * `session.usage_record` event with the figures under `data.usage` (measured: `tests/fixtures/events-1.0.121-usage.jsonl`,
 * and no `assistant.usage` event at all); an `assistant.usage` event carries them in `data` itself, and a session resumed
 * across a CLI upgrade holds both. Every record is validated on its own, so a malformed one is skipped without hiding the
 * others, and an older record keeps the turn number it always had (earlier turns never move when a newer record follows).
 *
 * Nothing here merges an older and a newer record: no event carries an id both formats share, and no CLI version has been
 * seen writing both for one call, so two records are two calls, however equal their figures. A version that does write both
 * for one call would be counted twice until the shared id is measured (declared GAP). `decodeEvents` already drops a repeated
 * event id.
 *
 * ONE MEANING (`TurnUsage`): `inputTokens` is the UNCACHED input. Copilot reports everything sent, cache reads and writes
 * included (vendor doc: copilot-sdk `docs/features/usage-and-billing.md`, "Per-call token counts"), so both are subtracted in
 * `reported`, here and nowhere else, never below zero, and the cache counts stand beside the result.
 */
export function eventUsage(events: readonly EventLine[]): readonly TurnUsage[] {
  return events.flatMap(event => reported(event) ?? []).map((call, index) => ({ turn: index + 1, ...call }));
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
