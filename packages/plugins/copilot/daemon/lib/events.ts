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

/**
 * One turn per model call, in file order. Legacy `assistant.usage` carries its counts in `data`;
 * pinned CLI 1.0.121 `session.usage_record` carries them in `data.usage`. A resumed file may contain both.
 *
 * ONE MEANING (`TurnUsage`): `inputTokens` is the UNCACHED input. Copilot's `inputTokens` counts everything sent, cache reads
 * and writes included (docs/features/usage-and-billing.md#per-call-token-counts in the Copilot SDK), so both are
 * subtracted here, never below zero, and the cache counts stand beside the result.
 */
export function eventUsage(events: readonly EventLine[]): readonly TurnUsage[] {
  const turns: TurnUsage[] = [];
  for (const event of events) {
    const nested = event.data.usage;
    const data =
      event.type === 'assistant.usage'
        ? event.data
        : event.type === 'session.usage_record' &&
            typeof nested === 'object' &&
            nested !== null &&
            !Array.isArray(nested)
          ? (nested as Record<string, unknown>)
          : undefined;
    if (data === undefined) continue;
    const input = count.safeParse(data.inputTokens);
    const output = count.safeParse(data.outputTokens);
    if (!input.success || !output.success) continue;
    const cacheRead = count.safeParse(data.cacheReadTokens);
    const cacheWrite = count.safeParse(data.cacheWriteTokens);
    const model = text(data.model);
    turns.push({
      turn: turns.length + 1,
      at: at(event),
      ...(model === undefined ? {} : { model }),
      inputTokens: Math.max(
        0,
        input.data - (cacheRead.success ? cacheRead.data : 0) - (cacheWrite.success ? cacheWrite.data : 0),
      ),
      outputTokens: output.data,
      ...(cacheRead.success ? { cacheReadTokens: cacheRead.data } : {}),
      ...(cacheWrite.success ? { cacheWriteTokens: cacheWrite.data } : {}),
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
