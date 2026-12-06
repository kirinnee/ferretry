/**
 * A PAGE OF OLDER HISTORY: the newest events that sit before a byte of a session's transcript.
 *
 * The chat used to read the newest events of a session and nothing else, so in a long conversation the
 * reader scrolled up into a wall — whatever was older than one tail could not be reached at all. A page
 * is the tail's mirror image: where a tail ends at the end of the file, a page ends at a byte the caller
 * names (`before`), which is where the history it already holds begins. Asking again with the page's
 * own `start` reads the page before that one, until `start` is `0` and the conversation is whole.
 *
 * COORDINATES ARE RECORD BOUNDARIES. A page never begins inside a record: the events of one record — a
 * Claude message with thinking, text and a tool call, say — are kept or dropped together. So two pages
 * that meet at a `start` share no record and miss none, and the client can lay them end to end.
 *
 * WHAT IT COSTS. The bytes the page covers, read forward through a window that stops at `before` (see
 * `TranscriptWindowOptions.end`), never the file. A page starts small and widens towards its scan
 * bound only while it has found fewer events than it was asked for, exactly as a tail does; a stretch
 * of the file with nothing to show — one pasted screenshot, a run of bookkeeping records — is stepped
 * over by `start` moving back the whole scan, so the next page always begins further back.
 */

import type { TranscriptBatch, TranscriptEvent, TranscriptSource } from '../transcript/types.ts';

/** The windows a page tries, from its end backwards, before the last one ({@link MAX_LOG_PAGE_SCAN_BYTES}). */
const LOG_PAGE_GROWTH_BYTES: readonly number[] = [512 * 1024, 2 * 1024 * 1024, 8 * 1024 * 1024];

/**
 * The furthest back from its end one page reads.
 *
 * It is the per-record bound (`DEFAULT_MAX_PENDING_BYTES`), so any record the source can parse at all
 * fits inside one page's scan, and a page that found nothing in it hands back a `start` that far back.
 */
const MAX_LOG_PAGE_SCAN_BYTES = 64 * 1024 * 1024;

/** The steps one page window may take: a scan of {@link MAX_LOG_PAGE_SCAN_BYTES} in 8 MiB steps, with room. */
const PAGE_STEP_LIMIT = 64;

/**
 * The furthest forward one read goes from its start: the backward page's scan bound plus one 8 MiB step. The extra
 * step is what lets a record larger than the per-record bound (which the window drops, once more than that is
 * pending) be passed over: a window ending exactly at the bound would hold such a record's first 64 MiB as a
 * pending partial for ever and never move on.
 */
const MAX_FORWARD_READ_BYTES = MAX_LOG_PAGE_SCAN_BYTES + 8 * 1024 * 1024;

/** Which bytes a page may come from, and how many events it holds. */
export interface TranscriptPageRange {
  /** The lowest byte the page may read from — `0` for "anywhere older". */
  readonly from: number;
  /** The byte the page ends BEFORE: where the history the caller already holds begins. */
  readonly before: number;
  readonly limit: number;
}

/** A page: its events, oldest first, and the record boundary it begins at. */
export interface TranscriptPage {
  readonly events: readonly TranscriptEvent[];
  /**
   * Where the page begins, which is where the page before it ends. Always a record boundary or the
   * page's `from`, and always below `before` unless `before` was already at `from`.
   */
  readonly start: number;
}

/**
 * The newest `limit` events of `events`, widened back to the start of the record the cut fell in, and
 * whether anything was dropped. Every event of one record carries that record's byte offset, and a
 * record's events are contiguous, so a cut moved back over equal offsets never splits a record.
 */
export function newestWholeRecords(
  events: readonly TranscriptEvent[],
  limit: number,
): { readonly events: readonly TranscriptEvent[]; readonly trimmed: boolean } {
  if (events.length <= limit) return { events, trimmed: false };
  let cut = events.length - limit;
  while (cut > 0 && sameRecord(events[cut - 1], events[cut])) cut -= 1;
  return { events: cut === 0 ? events : events.slice(cut), trimmed: cut > 0 };
}

const sameRecord = (left: TranscriptEvent | undefined, right: TranscriptEvent | undefined): boolean =>
  left?.byteOffset !== undefined && left.byteOffset === right?.byteOffset;

/**
 * A tail as the first page of a chat: its events from a record boundary on, and that boundary.
 *
 * A tail of exactly `limit` events may have been cut inside its first record, so that record is left to
 * the page before — which holds it whole — rather than shown in part and then again in full. A tail
 * that held fewer than `limit` events began at the start of the file or at its byte bound; either way its
 * first event's record is where it begins. A tail with no events at all begins at `size`, the end of the
 * file, so the page before it is "everything".
 *
 * `undefined` when the whole tail is ONE record that may have been cut: there is no boundary inside it
 * to begin at, so the caller reads the page before `size` instead, which keeps that record whole.
 */
export function tailPage(events: readonly TranscriptEvent[], limit: number, size: number): TranscriptPage | undefined {
  const first = events[0];
  if (first === undefined) return { events, start: size };
  if (events.length < limit) return { events, start: first.byteOffset ?? 0 };
  let cut = 0;
  while (cut < events.length && sameRecord(first, events[cut])) cut += 1;
  if (cut === events.length) return undefined;
  const kept = events.slice(cut);
  return { events: kept, start: kept[0]?.byteOffset ?? 0 };
}

/**
 * The newest events of whole records in `[range.from, range.before)` of `file`, at most `range.limit` of
 * them unless one record holds more, and where they begin.
 *
 * Throws when the file was replaced or truncated under the read, which the caller reports as an
 * unreadable transcript rather than a short page.
 */
export async function readTranscriptPage(
  source: TranscriptSource,
  file: string,
  sessionId: string,
  range: TranscriptPageRange,
  growth: readonly number[] = LOG_PAGE_GROWTH_BYTES,
  maxScan: number = MAX_LOG_PAGE_SCAN_BYTES,
): Promise<TranscriptPage> {
  const before = Math.max(0, range.before);
  const floor = Math.min(Math.max(0, range.from), before);
  if (before === floor) return { events: [], start: floor };
  const sizes = [...growth.filter(size => size < maxScan), maxScan];
  let page: TranscriptPage = { events: [], start: floor };
  for (const size of sizes) {
    const begin = Math.max(floor, before - size);
    const read = await pageWindow(source, file, sessionId, begin, before, range.limit);
    // Nothing was dropped and the window began at the floor: the page is everything from there.
    const whole = !read.trimmed && begin === floor;
    page = {
      events: read.events,
      start: read.trimmed ? (read.events[0]?.byteOffset ?? begin) : whole ? floor : (read.firstRecord ?? begin),
    };
    if (read.trimmed || whole) break;
  }
  return page;
}

/** One window of a page: its newest whole records, whether any were dropped, and its first record. */
async function pageWindow(
  source: TranscriptSource,
  file: string,
  sessionId: string,
  begin: number,
  before: number,
  limit: number,
): Promise<{
  readonly events: readonly TranscriptEvent[];
  readonly trimmed: boolean;
  readonly firstRecord: number | undefined;
}> {
  const window = source.window(file, { sessionId, start: { at: 'offset', byteOffset: begin }, end: before });
  let events: readonly TranscriptEvent[] = [];
  let trimmed = false;
  let firstRecord: number | undefined;
  for (let step = 0; step < PAGE_STEP_LIMIT; step += 1) {
    const { batch, more } = await window.next();
    if (batch !== undefined) {
      if (batch.reset) throw new Error('the transcript was replaced while a page of it was read');
      firstRecord ??= batchStart(batch);
      const kept = newestWholeRecords(
        [...events, ...batch.events.filter(event => (event.byteOffset ?? 0) < before)],
        limit,
      );
      events = kept.events;
      trimmed ||= kept.trimmed;
    }
    if (!more) break;
  }
  return { events, trimmed, firstRecord };
}

/** Where the first record a batch read begins: its first raw record, or failing that its first event. */
const batchStart = (batch: TranscriptBatch): number | undefined =>
  batch.rawRecords?.[0]?.byteOffset ?? batch.events[0]?.byteOffset;

/** The bytes one boundary scan reads at a time. */
const BOUNDARY_SCAN_CHUNK_BYTES = 64 * 1024;

/** Reads at most `length` bytes from `offset` of the file a page came from; fewer only where the file ends. */
export type ReadBytes = (offset: number, length: number) => Promise<Uint8Array>;

/**
 * The byte just after the line feed that ends the record beginning at `from`, looking no further than `size`:
 * where that record ends, so the next read starts on a record boundary. `undefined` when no line feed lies in
 * `[from, min(size, from + maxScan))`, which is a record that is still being written (or one past the bound).
 */
async function recordEnd(
  read: ReadBytes,
  from: number,
  size: number,
  maxScan: number = MAX_LOG_PAGE_SCAN_BYTES,
): Promise<number | undefined> {
  const stop = Math.min(size, from + maxScan);
  for (let at = from; at < stop; ) {
    const bytes = await read(at, Math.min(BOUNDARY_SCAN_CHUNK_BYTES, stop - at));
    if (bytes.byteLength === 0) return undefined;
    const feed = bytes.indexOf(0x0a);
    if (feed >= 0) return at + feed + 1;
    at += bytes.byteLength;
  }
  return undefined;
}

/**
 * The byte after the last line feed in `[floor, size)`: the end of the last WHOLE record of a file `size` bytes
 * long, however the harness's writer stands. `floor` when there is none (or none within the scan bound), which is a
 * smaller, still-correct answer: a read from it only looks at more bytes.
 */
export async function lastBoundary(
  read: ReadBytes,
  floor: number,
  size: number,
  maxScan: number = MAX_LOG_PAGE_SCAN_BYTES,
): Promise<number> {
  const stop = Math.max(floor, size - maxScan);
  for (let at = size; at > stop; ) {
    const begin = Math.max(stop, at - BOUNDARY_SCAN_CHUNK_BYTES);
    const bytes = await read(begin, at - begin);
    const feed = bytes.lastIndexOf(0x0a);
    if (feed >= 0) return begin + feed + 1;
    at = begin;
  }
  return floor;
}

/**
 * Where the TAIL page's whole records end, taken from what it SERVED and from nothing older: the byte after the record
 * of its last event, found by scanning to the file's end (so a record appended after the page was located, and served
 * by the tail read that came later, is counted). Never a floor taken from an earlier size, which would put `end` before
 * a served record and serve it twice. Records after the last event render nothing and are simply read again by the
 * next forward read, which serves no event for them.
 *
 * A tail that served nothing ends after the last line feed of the file as it stood at `size`, scanning from byte 0
 * (never from the page's `start`, which is the size itself for an empty tail and could sit inside a record the harness
 * is still writing): everything below it is whole records that rendered nothing, and the rest is read forward later.
 *
 * `undefined` when a served event's record has no line feed or has no offset: the caller answers unreadable rather
 * than guess a boundary that could repeat or skip a record.
 */
export async function tailEnd(
  read: ReadBytes,
  events: readonly TranscriptEvent[],
  size: number,
  maxScan: number = MAX_LOG_PAGE_SCAN_BYTES,
): Promise<number | undefined> {
  const last = events[events.length - 1];
  if (last === undefined) return await lastBoundary(read, 0, size, maxScan);
  if (last.byteOffset === undefined) return undefined;
  return await recordEnd(read, last.byteOffset, Number.MAX_SAFE_INTEGER, maxScan);
}

/**
 * Where the whole records a page served end: the byte after the record of its LAST event, or `floor` when it served
 * none. Never the file's size, which may fall inside a record the harness is still writing.
 */
export async function pageEnd(
  read: ReadBytes,
  events: readonly TranscriptEvent[],
  floor: number,
  size: number,
): Promise<number> {
  const last = events[events.length - 1];
  if (last?.byteOffset === undefined) return floor;
  return Math.max(floor, (await recordEnd(read, last.byteOffset, size)) ?? floor);
}

/** A forward read: the newest whole records after a byte, where they begin, and where the whole records end. */
export interface TranscriptForwardPage {
  readonly events: readonly TranscriptEvent[];
  /** The lowest byte the page covers: the byte asked for, or the first kept record when the newest were cut from more. */
  readonly start: number;
  /** The byte after the last WHOLE record the read went through; a half-written last line lies after it. */
  readonly end: number;
}

/**
 * Every whole record from `from` to the end of the file, the newest `limit` events of them, reading no further than
 * {@link MAX_FORWARD_READ_BYTES} from `from` (the caller reads on from `end`).
 *
 * `end` is the window's own answer to "how far did whole records go": the bytes it read minus the partial last
 * line it carries, so a record the harness is still writing is never served and `end` stops before it. It is a record
 * boundary except after a record larger than the per-record bound (64 MiB): the window drops that record without
 * parsing it, and `end` can then land inside it. The next read realigns to the next line feed and the fragment is not
 * valid JSON, so nothing wrong is served; only the "whole record" promise is not exact there. `undefined`
 * when the file was replaced or truncated under the read, or could not be placed (the caller answers stale or
 * unreadable). A read stops after {@link PAGE_STEP_LIMIT} steps with its `end` where it got to; the caller reads on
 * from there.
 */
export async function readTranscriptForward(
  source: TranscriptSource,
  file: string,
  sessionId: string,
  from: number,
  limit: number,
): Promise<TranscriptForwardPage | undefined> {
  const window = source.window(file, {
    sessionId,
    start: { at: 'offset', byteOffset: from },
    end: from + MAX_FORWARD_READ_BYTES,
  });
  let events: readonly TranscriptEvent[] = [];
  let trimmed = false;
  let end: number | undefined;
  for (let step = 0; step < PAGE_STEP_LIMIT; step += 1) {
    const { batch, more } = await window.next();
    if (batch !== undefined) {
      if (batch.reset) return undefined;
      const kept = newestWholeRecords([...events, ...batch.events], limit);
      events = kept.events;
      trimmed ||= kept.trimmed;
      end = batch.cursor.byteOffset - batch.cursor.pendingBytes;
    }
    if (!more) break;
  }
  if (end === undefined) return undefined;
  return { events, start: trimmed ? (events[0]?.byteOffset ?? from) : from, end: Math.max(end, from) };
}
