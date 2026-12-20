/**
 * A BOUNDED FORWARD READ OF A TRANSCRIPT, for the context analysis.
 *
 * Where a log page keeps only the newest events of a stretch, an analysis needs EVERY event from the byte it left off
 * at, so this reads whole records from `from` and stops once it has gone `maxBytes` further (the window's own end), never
 * the whole file. The caller reads on from `end`, which is a record boundary: a record the harness is still writing, or
 * one that straddles the bound, is left for the next read.
 *
 * A single record bigger than `maxBytes` would make a read that never moves, so a read that made no progress is retried
 * once with the widest window one read may take ({@link MAX_EVENTS_WINDOW_BYTES}, the page scan bound plus one step); a
 * record bigger than that is reported as stuck by `end` still equal to `from` and the caller says so.
 */
import type { TranscriptEvent, TranscriptSource } from '../transcript/types.ts';

/** The most bytes one window may span: the per-record bound plus one 8 MiB step, as a forward log read allows. */
export const MAX_EVENTS_WINDOW_BYTES = 72 * 1024 * 1024;

/** The steps one window may take (each step is one bounded read of at most 8 MiB). */
const STEP_LIMIT = 16;

export interface TranscriptEventsRead {
  readonly events: readonly TranscriptEvent[];
  readonly incompleteUsage?: boolean;
  /** The byte after the last whole record read; equal to `from` only when nothing could be read. */
  readonly end: number;
}

async function window(
  source: TranscriptSource,
  file: string,
  sessionId: string,
  from: number,
  span: number,
): Promise<TranscriptEventsRead | undefined> {
  const reading = source.window(file, { sessionId, start: { at: 'offset', byteOffset: from }, end: from + span });
  const events: TranscriptEvent[] = [];
  let end = from;
  let incompleteUsage = false;
  for (let step = 0; step < STEP_LIMIT; step += 1) {
    const { batch, more } = await reading.next();
    if (batch !== undefined) {
      // A file replaced or truncated under the read is another file than the offsets came from.
      if (batch.reset) return undefined;
      // A read the file could not serve is a failure, never a short page: the source reports it as an issue.
      if (batch.issues.some(issue => issue.code === 'source-read-failed' || issue.code === 'source-missing'))
        throw new Error('the transcript could not be read');
      incompleteUsage ||= batch.issues.some(issue => issue.code === 'invalid-json' || issue.code === 'invalid-record');
      events.push(...batch.events);
      end = Math.max(end, batch.cursor.byteOffset - batch.cursor.pendingBytes);
    }
    if (!more) break;
  }
  return { events, end, ...(incompleteUsage ? { incompleteUsage: true } : {}) };
}

/** Every event of the whole records in `[from, from + maxBytes)`, or `undefined` when the file was replaced under the read. */
export async function readTranscriptEventsFrom(
  source: TranscriptSource,
  file: string,
  sessionId: string,
  from: number,
  maxBytes: number,
): Promise<TranscriptEventsRead | undefined> {
  const first = await window(source, file, sessionId, from, maxBytes);
  if (first === undefined || first.end > from || maxBytes >= MAX_EVENTS_WINDOW_BYTES) return first;
  return await window(source, file, sessionId, from, MAX_EVENTS_WINDOW_BYTES);
}
