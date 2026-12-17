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

/**
 * One turn per model call: the tokens the model reported for it. The pinned 1.0.121 writes each call as a
 * `session.usage_record` event with the figures under `data.usage` (measured: `tests/fixtures/events-1.0.121-usage.jsonl`,
 * and no `assistant.usage` event at all); an `assistant.usage` event carries them in `data` itself. A file that has any
 * usage record is read from those alone, so one call is never counted twice.
 */
export function eventUsage(events: readonly EventLine[]): readonly TurnUsage[] {
  const recorded = events.some(event => event.type === 'session.usage_record');
  const turns: TurnUsage[] = [];
  for (const event of events) {
    const data = recorded
      ? event.type === 'session.usage_record'
        ? usageRecord(event)
        : undefined
      : event.type === 'assistant.usage'
        ? event.data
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
      inputTokens: input.data,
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
