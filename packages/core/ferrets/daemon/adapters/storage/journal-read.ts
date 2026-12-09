import {
  MAX_STATE_RANGE_BYTES,
  type StateAppended,
  type StateLine,
  type StatePort,
  type StateVersion,
} from '@ferretry/kernel/contract';
import { FerretHistoryFiles } from '../../../contract/index.ts';
import type { SessionId } from '../../lib/session-id.ts';
import type { SessionEvent } from '../../lib/storage-types.ts';
import {
  createSessionEvent,
  encodeSessionEvent,
  JournalScanner,
  parseSessionEvent,
} from '../../lib/storage/journal.ts';
import type { JournalRead } from './session-storage-shapes.ts';
import { fileOf } from './session-storage-support.ts';

/** The most bytes one read of a journal asks for: a page. No read, and no parse, of a journal is ever larger (but for one line). */
export const JOURNAL_PAGE_BYTES = 64 * 1024;

/** One page of a journal: the whole lines of one window, where the next page begins, and the file as the page saw it. */
interface JournalPage {
  readonly lines: readonly StateLine<unknown>[];
  readonly next: number;
  readonly end: boolean;
  readonly version: StateVersion;
}

/**
 * The journal from byte `from` on, a page at a time (one range read each, `pageBytes` long), so a journal of any size is
 * never held or parsed in one piece. A window that held no whole line (one line longer than the page) is read again
 * wider, up to the port's cap; a line that does not fit even then ends the read with a thrown fault, like an io one.
 * Nothing is yielded for a journal that does not exist.
 */
export async function* journalPages(
  state: StatePort,
  id: SessionId,
  from = 0,
  pageBytes = JOURNAL_PAGE_BYTES,
): AsyncGenerator<JournalPage, void, undefined> {
  let cursor = from;
  let length = pageBytes;
  for (;;) {
    const range = await state.range(FerretHistoryFiles, { offset: cursor, length, name: id });
    if (range === undefined) return;
    if (range.next === cursor && !range.end) {
      if (length >= MAX_STATE_RANGE_BYTES) throw new Error(`a journal line at byte ${cursor} is larger than a read`);
      length = Math.min(length * 2, MAX_STATE_RANGE_BYTES);
      continue;
    }
    yield range;
    if (range.end) return;
    cursor = range.next;
    length = pageBytes;
  }
}

/**
 * A session's journal read once, a page at a time, each record folded into the scan as its page arrives: a journal of
 * any size costs its pointers and one page, never its lines. A read that fails part way ends with a damaged line, as
 * it always did.
 */
export async function readJournalScan(state: StatePort, id: SessionId): Promise<JournalRead> {
  const scanner = new JournalScanner({ file: fileOf(FerretHistoryFiles, id), sessionId: id });
  let complete = true;
  try {
    for await (const page of journalPages(state, id))
      for (const line of page.lines) scanner.push({ value: line.value, offset: line.offset, length: line.length });
  } catch (error) {
    scanner.push({
      damaged: `event record could not be read: ${error instanceof Error ? error.message : String(error)}`,
    });
    complete = false;
  }
  return { scan: scanner.scan(), count: scanner.count, complete };
}

/**
 * The journal lines the pointers name, by the byte offset of each: exactly the pointed bytes are read (pointers close
 * together share a read, which never spans more than a page), and a journal of any size costs only what is asked for. The
 * answer holds a line under its offset only if one begins there; the caller proves each against its pointer, so a
 * pointer that is wrong is simply absent or refused, never believed. A read that fails leaves its lines absent.
 *
 * `indexedVersion` is the file version the pointers were indexed against, when known: a read that finds the file at any
 * other version answers nothing at all (every line absent), so the caller re-indexes rather than trust stale offsets.
 */
export async function journalLinesAt(
  state: StatePort,
  id: SessionId,
  pointers: readonly { readonly byteOffset: number; readonly byteLength: number }[],
  indexedVersion?: string,
): Promise<Map<number, unknown>> {
  const found = new Map<number, unknown>();
  const wanted = new Set(pointers.map(pointer => pointer.byteOffset));
  const ordered = [...new Map(pointers.map(pointer => [pointer.byteOffset, pointer])).values()].sort(
    (left, right) => left.byteOffset - right.byteOffset,
  );
  try {
    for (let at = 0; at < ordered.length; ) {
      const first = ordered[at] as (typeof ordered)[number];
      let end = first.byteOffset + first.byteLength + 1;
      for (at += 1; at < ordered.length; at += 1) {
        const next = ordered[at] as (typeof ordered)[number];
        const reach = next.byteOffset + next.byteLength + 1;
        if (reach - first.byteOffset > JOURNAL_PAGE_BYTES) break;
        end = Math.max(end, reach);
      }
      const range = await state.range(FerretHistoryFiles, {
        offset: first.byteOffset,
        length: Math.min(end - first.byteOffset, MAX_STATE_RANGE_BYTES),
        name: id,
      });
      if (indexedVersion !== undefined && range?.version.etag !== indexedVersion) return new Map();
      for (const line of range?.lines ?? []) if (wanted.has(line.offset)) found.set(line.offset, line.value);
    }
  } catch {
    // What was read before the fault stands; the lines past it are absent, so the caller refuses them.
  }
  return found;
}

/** The span the end of a journal is first read through, and the most it ever widens to before the caller reads in full. */
const END_WINDOW_BYTES = 32 * 1024;
const END_WINDOW_LIMIT_BYTES = 4 * 1024 * 1024;

/** What the end of a journal says: the highest sequence in the span and how many whole records the span held. */
interface JournalEndRead {
  readonly lastSequence: number;
  readonly records: number;
}

/**
 * The journal's end from a bounded read of its last bytes (one whole record at least, the span widening until it
 * holds one), never the whole file. `undefined` when no span up to the limit held a whole record of a journal that
 * has bytes, or the read failed: the caller then reads in full, as it always did. A torn last line is not a record.
 */
async function readJournalEnd(state: StatePort, id: SessionId, size: number): Promise<JournalEndRead | undefined> {
  if (size === 0) return { lastSequence: 0, records: 0 };
  try {
    for (let span = END_WINDOW_BYTES; ; span *= 4) {
      const read = await state.tail(FerretHistoryFiles, { maxBytes: Math.min(span, END_WINDOW_LIMIT_BYTES), name: id });
      let lastSequence = 0;
      let records = 0;
      for (const record of read.records) {
        const event = parseSessionEvent(record, id);
        if (event === undefined) continue;
        records += 1;
        lastSequence = Math.max(lastSequence, event.sequence);
      }
      if (records > 0) return { lastSequence, records };
      if (span >= size || span >= END_WINDOW_LIMIT_BYTES) return undefined;
    }
  } catch {
    return undefined;
  }
}

/** What is kept of one journal between appends: the file as it stood after the last append, and where its end is. */
export interface JournalEnd {
  /** The file identity (one `lstat`) the rest was true of: anything else that touched the file moves it. */
  readonly etag: string;
  readonly size: number;
  /** The lines the journal holds, when known: the position the next record lands at. */
  readonly lines: number | undefined;
  readonly lastSequence: number;
}

/** The journals whose end is kept at once: one small record each, the oldest forgotten first. */
const KEPT_ENDS = 1024;

/**
 * Where each journal ends, so an append never reads the journal to find out: the last sequence, the line count and
 * the file's identity after the last append, kept in memory. An end is believed only while the file still has the
 * identity it was recorded with; a journal touched by anyone else, or one not seen yet, is seeded from the index
 * row's claim proved by one bounded read of its last bytes, or read in full by the caller.
 */
export class JournalEnds {
  readonly #kept = new Map<SessionId, JournalEnd>();

  constructor(private readonly state: StatePort) {}

  /** The kept end, if the file is still the one it was recorded for. */
  async held(id: SessionId): Promise<JournalEnd | undefined> {
    const kept = this.#kept.get(id);
    if (kept === undefined) return undefined;
    const version = await this.state.version(FerretHistoryFiles, id).catch(() => undefined);
    // `settled` is not required: every writer only appends (the size always moves) and all run in one serial lane per journal; a compaction writer would have to require it.
    if (version?.etag === kept.etag) return kept;
    this.#kept.delete(id);
    return undefined;
  }

  /**
   * The end of a journal not yet kept, from the last bytes alone: the highest sequence the last whole records show.
   * `claim` is what the index row says (lines and last sequence): the end is returned only if the bytes bear it out.
   */
  async seed(
    id: SessionId,
    claim?: { readonly lines: number; readonly lastSequence: number },
  ): Promise<JournalEnd | undefined> {
    const version = await this.state.version(FerretHistoryFiles, id).catch(() => undefined);
    if (version === undefined) return undefined;
    const end = await readJournalEnd(this.state, id, version.size);
    if (end === undefined || (claim !== undefined && end.lastSequence !== claim.lastSequence)) return undefined;
    // The file must not have moved while its end was read.
    const after = await this.state.version(FerretHistoryFiles, id).catch(() => undefined);
    if (after?.etag !== version.etag) return undefined;
    const seeded = { etag: version.etag, size: version.size, lines: claim?.lines, lastSequence: end.lastSequence };
    this.#remember(id, seeded);
    return seeded;
  }

  /**
   * A record of `entry` has just been appended after a file of `before` bytes: the end is now
   * `lines` / `lastSequence`, if the file grew by that much and so cannot have been touched by anyone else.
   */
  async wrote(
    id: SessionId,
    written: {
      readonly before: number;
      /** Where the record landed: its bytes, and the newline that ends it, are in the file. */
      readonly placed: StateAppended;
      readonly lines: number | undefined;
      readonly lastSequence: number;
    },
  ): Promise<void> {
    const version = await this.state.version(FerretHistoryFiles, id).catch(() => undefined);
    if (version === undefined || version.size < written.placed.offset + written.placed.length + 1) {
      this.#kept.delete(id);
      return;
    }
    this.#remember(id, {
      etag: version.etag,
      size: version.size,
      lines: written.lines,
      lastSequence: written.lastSequence,
    });
  }

  /**
   * The kept end of a journal an index row vouches for, the file's size, and whether it is `quick`: the row and the kept end agree on the
   * lines and the last sequence, so the journal need not be read at all. Anything else is read in full by the caller.
   */
  async vouched(
    id: SessionId,
    row: { readonly journal?: { readonly size: number } | null; readonly lastSequence: number } | undefined,
  ): Promise<{ readonly kept: JournalEnd | undefined; readonly quick: boolean; readonly before: number }> {
    const sizeNow = async () => (await this.state.version(FerretHistoryFiles, id).catch(() => undefined))?.size ?? 0;
    if (row?.journal == null) return { kept: undefined, quick: false, before: await sizeNow() };
    const kept =
      (await this.held(id)) ?? (await this.seed(id, { lines: row.journal.size, lastSequence: row.lastSequence }));
    return {
      kept,
      quick: kept !== undefined && kept.lines === row.journal.size && kept.lastSequence === row.lastSequence,
      before: kept?.size ?? (await sizeNow()),
    };
  }

  /** Append one event to a journal without an index row's word for its end: the end is kept, or read from its last bytes, else read through. */
  async appendHistory(id: SessionId, type: string, data: unknown, time: string): Promise<SessionEvent> {
    const kept = (await this.held(id)) ?? (await this.seed(id));
    let last = kept?.lastSequence ?? 0;
    if (kept === undefined) {
      for await (const line of this.state.lines(FerretHistoryFiles, id)) {
        const event = parseSessionEvent(line, id);
        if (event !== undefined) last = Math.max(last, event.sequence);
      }
    }
    const event = createSessionEvent(id, last, time, type, data);
    const entry = encodeSessionEvent(event);
    const placed = await this.state.append(FerretHistoryFiles, entry, id);
    if (kept !== undefined) {
      const lines = kept.lines === undefined ? undefined : kept.lines + 1;
      await this.wrote(id, { before: kept.size, placed, lines, lastSequence: event.sequence });
    }
    return event;
  }

  #remember(id: SessionId, end: JournalEnd): void {
    this.#kept.delete(id);
    this.#kept.set(id, end);
    const oldest = this.#kept.keys().next().value;
    if (this.#kept.size > KEPT_ENDS && oldest !== undefined) this.#kept.delete(oldest);
  }
}
