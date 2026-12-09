import type { StatePort } from '@ferretry/kernel/contract';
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

/**
 * A session's journal read once, each record folded into the scan as the state port hands it out: a journal of any
 * size costs its pointers, never its lines. A read that fails part way ends with a damaged line, as it always did.
 */
export async function readJournalScan(state: StatePort, id: SessionId): Promise<JournalRead> {
  const scanner = new JournalScanner({ file: fileOf(FerretHistoryFiles, id), sessionId: id });
  let complete = true;
  try {
    for await (const value of state.lines(FerretHistoryFiles, id)) scanner.push({ value });
  } catch (error) {
    scanner.push({
      damaged: `event record could not be read: ${error instanceof Error ? error.message : String(error)}`,
    });
    complete = false;
  }
  return { scan: scanner.scan(), count: scanner.count, complete };
}

/**
 * The journal lines at the given positions, holding only those: the journal itself is never held. A position the read
 * never reached (the journal is shorter, or the read failed first) is absent from the answer.
 *
 * With `total` (the lines the journal holds, as the index knows them) the lines are taken from a bounded read of the
 * journal's end, which grows until it reaches the lowest position asked for: a recent position costs the span, never
 * the journal. A `total` that is wrong puts a different line at a position, which the caller's proof of each line
 * against its index pointer refuses; without one, or when the span limit is reached first, the journal is read from
 * its start as it always was.
 */
export async function journalLinesAt(
  state: StatePort,
  id: SessionId,
  positions: ReadonlySet<number>,
  total?: number,
): Promise<Map<number, unknown>> {
  const found = new Map<number, unknown>();
  if (positions.size === 0) return found;
  if (total !== undefined) {
    const wanted = [...positions].filter(position => position < total);
    if (wanted.length === 0) return found;
    const lowest = Math.min(...wanted);
    // Only for lines near the end: an early position is cheaper from the start, where the scan stops at it.
    const nearEnd = total - lowest <= NEAR_END_LINES;
    try {
      for (let span = END_WINDOW_BYTES; nearEnd && span <= END_WINDOW_LIMIT_BYTES; span *= 4) {
        const read = await state.tail(FerretHistoryFiles, { maxBytes: span, name: id });
        const first = total - read.records.length;
        if (first > lowest) continue;
        for (const position of wanted) {
          const record = read.records[position - first];
          if (record !== undefined) found.set(position, record);
        }
        return found;
      }
    } catch {
      // The end could not be read: the scan below answers, or fails the way it always did.
    }
  }
  const last = Math.max(...positions);
  let position = 0;
  try {
    for await (const value of state.lines(FerretHistoryFiles, id)) {
      if (positions.has(position)) found.set(position, value);
      position += 1;
      if (position > last) break;
    }
  } catch {
    // What was read before the fault stands; the positions past it are absent, so the caller refuses them.
  }
  return found;
}

/** The span the end of a journal is first read through, and the most it ever widens to before the caller reads in full. */
const END_WINDOW_BYTES = 32 * 1024;
const END_WINDOW_LIMIT_BYTES = 4 * 1024 * 1024;

/** How many lines from the end a position may be and still be read from the journal's last bytes. */
const NEAR_END_LINES = 1024;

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
      /** The record appended: its bytes are its JSON and a newline (at least). */
      readonly entry: unknown;
      readonly lines: number | undefined;
      readonly lastSequence: number;
    },
  ): Promise<void> {
    const version = await this.state.version(FerretHistoryFiles, id).catch(() => undefined);
    if (version === undefined || version.size < written.before + JSON.stringify(written.entry).length + 1) {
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
    await this.state.append(FerretHistoryFiles, entry, id);
    if (kept !== undefined) {
      const lines = kept.lines === undefined ? undefined : kept.lines + 1;
      await this.wrote(id, { before: kept.size, entry, lines, lastSequence: event.sequence });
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
