/**
 * ONE POLL OF A DATABASE-BACKED CONVERSATION: the named columns of the session's rows, read in ONE read transaction and handed on as
 * raw rows. Pure over a small `SqlReader`, so it is the same code under a worker, a test and a recording wrapper.
 *
 *   - ONE transaction for every select of a poll (`BEGIN` … `COMMIT`, ended at once): a part is never read in a state its message
 *     row has already moved past, and a long read never holds back the owner's checkpoints.
 *   - A SCAN POSITION PER TABLE: each of the two timed tables has its own exact continuation key `(time, key…)` — the last row the
 *     scan TOOK. The forward read goes on strictly after it, in `(time, key…)` order a page at a time, up to a cap PER TABLE, and the
 *     position it answers is the last row it actually delivered, nothing more. So a table the cap cut short is not left behind
 *     by the other one, and any number of rows in one millisecond is passed. The position is the caller's to keep.
 *   - OVERLAP: below the position, the rows of the last `overlapMs` are read again (the newest {@link PollRequest.overlapRows} of them),
 *     so a commit that lands late, or a clock that steps back, loses nothing; the translator and the log drop what they know. An
 *     overlap read never moves the position.
 *   - The OPEN messages named by the translator's cursor are read by key (the message and all its parts), whatever their time.
 *   - Named columns only, from a descriptor whose identifiers are plain words; the only tables are the descriptor's three.
 */
import type { RawRow, RowsDescriptor, RowsTimed } from '../../../contract/index.ts';
import { badIdentifier } from './descriptor.ts';

export interface SqlReader {
  all(sql: string, params: readonly (string | number)[]): readonly Record<string, unknown>[];
  exec(sql: string): void;
}

/**
 * The position of a timed table: the exact one of a row (its time, then its key columns in order), or a TIME ONLY (one part), which
 * means "after the whole millisecond of that time" and names no key (see {@link skipPast}). A time-only position is never compared
 * with a key column, so no key, whatever its text or its type, can sort on the wrong side of it.
 */
type ScanKey = readonly (string | number)[];

/** A position that holds only a time: every row of that millisecond is behind it, every row after it is ahead. */
const isTimeOnly = (key: ScanKey): boolean => key.length === 1;

/** The saved reader state may weigh this many characters, serialized: the runtime refuses a longer one (`runtime.ts`). */
export const SAVED_STATE_MAX = 4096;

/** A saved position holds text of at most this length and at most this many parts: the reader's saved state refuses any other. */
export const SAVED_KEY_TEXT_MAX = 400;
export const SAVED_KEY_PARTS_MAX = 8;

/** Whether a position can be SAVED and read back: bounded text, finite numbers only (a NULL or a long key cannot). */
export const isSavableKey = (key: readonly unknown[] | undefined): key is ScanKey =>
  key !== undefined &&
  key.length >= 1 &&
  key.length <= SAVED_KEY_PARTS_MAX &&
  key.every(
    part =>
      (typeof part === 'string' && part.length <= SAVED_KEY_TEXT_MAX) ||
      (typeof part === 'number' && Number.isFinite(part)),
  );

/** Where the forward read of each timed table goes on from: the last row it took. A table with none has not been read yet. */
export interface Scan {
  readonly messages?: ScanKey;
  readonly parts?: ScanKey;
}

export interface PollRequest {
  readonly session: string;
  readonly scan: Scan;
  readonly overlapMs: number;
  /** At most this many rows of the overlap are read again, per table (the newest). */
  readonly overlapRows: number;
  /** The messages the translator keeps open: read by key, with every part. */
  readonly openMessages: readonly string[];
  readonly pageRows: number;
  /** At most this many rows are taken going forward, per table. */
  readonly capRows: number;
}

export type PollRead =
  | {
      readonly ok: true;
      readonly rows: readonly RawRow[];
      /** A table's forward read stopped at the cap: more rows wait, and the next poll goes on from the position it answers. */
      readonly truncated: boolean;
      /**
       * The position of each table after this poll: the last row it took, or the one it was given when it took none. It is always one
       * that can be SAVED ({@link isSavableKey}): when the last row's own position cannot be, it is the last row of this poll whose
       * position can (the rows after it come again, which the overlap already allows), never a table's start.
       */
      readonly scan: Scan;
      /**
       * Rows were SKIPPED: a poll stopped at the cap with every row it took past the held position unsavable, so no exact position
       * past them exists. The position then goes after the whole millisecond of the last row taken (see {@link skipPast}) and the
       * rows of that millisecond that were not taken are not read. The caller says so in the log: it is a gap, never a silent loss.
       */
      readonly skipped?: true;
    }
  | { readonly ok: false; readonly reason: 'schema' };

const list = (names: readonly string[]): string => names.join(', ');
const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');
const role = (timed: RowsTimed, descriptor: RowsDescriptor): 'message' | 'part' =>
  timed === descriptor.messages ? 'message' : 'part';

/** The select for one page going forward: past the position when there is one (a row, or a whole millisecond), in order, for the session. */
function forwardSql(timed: RowsTimed, after: false | 'row' | 'time', limit: number): string {
  const order = list([timed.time, ...timed.key]);
  const past =
    after === false
      ? ''
      : after === 'time'
        ? ` AND ${timed.time} > ?`
        : ` AND (${order}) > (${marks(1 + timed.key.length)})`;
  return `SELECT ${list(timed.columns)} FROM ${timed.table} WHERE ${timed.session} = ? AND ${timed.time} >= ?${past} ORDER BY ${order} LIMIT ${limit}`;
}

/** The select for the overlap: the newest rows at or below the position, no older than the window, handed on oldest first. */
function overlapSql(timed: RowsTimed, timeOnly: boolean, limit: number): string {
  const order = list([timed.time, ...timed.key]);
  const descending = list([timed.time, ...timed.key].map(name => `${name} DESC`));
  const below = timeOnly ? `${timed.time} <= ?` : `(${order}) <= (${marks(1 + timed.key.length)})`;
  return `SELECT ${list(timed.columns)} FROM ${timed.table} WHERE ${timed.session} = ? AND ${timed.time} >= ? AND ${below} ORDER BY ${descending} LIMIT ${limit}`;
}

/** The statements this reader can ever prepare, for a test that none names another table or `*`. */
export function statementsOf(descriptor: RowsDescriptor): readonly string[] {
  const { session, messages, parts } = descriptor;
  return [
    `SELECT ${list(session.columns)} FROM ${session.table} WHERE ${session.key} = ?`,
    forwardSql(messages, false, 1),
    forwardSql(messages, 'row', 1),
    forwardSql(messages, 'time', 1),
    overlapSql(messages, false, 1),
    overlapSql(messages, true, 1),
    forwardSql(parts, false, 1),
    forwardSql(parts, 'row', 1),
    forwardSql(parts, 'time', 1),
    overlapSql(parts, false, 1),
    overlapSql(parts, true, 1),
    `SELECT ${list(messages.columns)} FROM ${messages.table} WHERE ${messages.session} = ? AND ${messages.parent} IN (?)`,
    `SELECT ${list(parts.columns)} FROM ${parts.table} WHERE ${parts.session} = ? AND ${parts.parent} IN (?) ORDER BY ${list(parts.key)}`,
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
  ];
}

const positionOf = (timed: RowsTimed, row: Record<string, unknown>): ScanKey =>
  [row[timed.time], ...timed.key.map(name => row[name])] as ScanKey;

/**
 * The position AFTER the whole millisecond of `time`, holding no key of any row: it is compared with the time column only, so a key
 * that sorts oddly (SQLite gives a bound number the key column's own text affinity, so a number is no safe stand-in for the lowest
 * key) can never fall on the wrong side of it. Every row of a later millisecond is read; the rows of this one that were not taken
 * are the gap the caller says. A time that is not a finite number cannot be stepped past, so it goes to the end of every time the
 * reader can name.
 */
export function skipPast(time: unknown): ScanKey {
  return [typeof time === 'number' && Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER];
}

/** What one table's poll gave: its rows (overlap first, then forward), its new position, and whether the cap stopped it. */
function readTable(
  db: SqlReader,
  timed: RowsTimed,
  kind: 'message' | 'part',
  request: PollRequest,
  held: ScanKey | undefined,
): {
  readonly rows: RawRow[];
  readonly position: ScanKey | undefined;
  readonly truncated: boolean;
  readonly skipped: boolean;
} {
  const rows: RawRow[] = [];
  if (held !== undefined) {
    const from = Math.max(0, Number(held[0]) - request.overlapMs);
    const below = db.all(overlapSql(timed, isTimeOnly(held), request.overlapRows), [
      request.session,
      from,
      ...(held as (string | number)[]),
    ]);
    for (const columns of [...below].reverse()) rows.push({ table: kind, columns });
  }
  let position = held;
  // The last position of this poll that can be saved; the held one until a row past it has one.
  let savable = held;
  let last: unknown;
  const settle = (truncated: boolean): ReturnType<typeof readTable> => {
    if (position === held || isSavableKey(position)) return { rows, position, truncated, skipped: false };
    // The last row's own position cannot be saved. The nearest one before it that can is exact (rows after it come again); only when
    // the poll took nothing past the held position with one that can does the read have to skip, and only a poll the cap cut short
    // is stuck by it (a whole table is read again next time, bounded).
    if (savable !== held) return { rows, position: savable, truncated, skipped: false };
    if (!truncated) return { rows, position: held, truncated, skipped: false };
    return { rows, position: skipPast(last), truncated, skipped: true };
  };
  let left = request.capRows;
  for (;;) {
    const take = Math.min(request.pageRows, left);
    if (take <= 0) return settle(true);
    const page = db.all(
      forwardSql(timed, position === undefined ? false : isTimeOnly(position) ? 'time' : 'row', take),
      position === undefined
        ? [request.session, 0]
        : [request.session, Number(position[0]), ...(position as (string | number)[])],
    );
    for (const columns of page) rows.push({ table: kind, columns });
    left -= page.length;
    if (page.length > 0) {
      const rowsOfPage = page as readonly Record<string, unknown>[];
      position = positionOf(timed, rowsOfPage[rowsOfPage.length - 1] as Record<string, unknown>);
      last = (rowsOfPage[rowsOfPage.length - 1] as Record<string, unknown>)[timed.time];
      for (let at = rowsOfPage.length - 1; at >= 0; at -= 1) {
        const candidate = positionOf(timed, rowsOfPage[at] as Record<string, unknown>);
        if (isSavableKey(candidate)) {
          savable = candidate;
          break;
        }
      }
    }
    if (page.length < take) return settle(false);
  }
}

/**
 * Reads one poll. A missing table or column (`no such …`) is `{ ok: false, reason: 'schema' }`; every other failure is the
 * caller's (busy, a damaged file): it propagates after the transaction is rolled back.
 */
export function readRows(db: SqlReader, descriptor: RowsDescriptor, request: PollRequest): PollRead {
  const bad = badIdentifier(descriptor);
  if (bad !== undefined) throw new Error(`the rows descriptor names ${JSON.stringify(bad)}, which is not a plain word`);
  const out: RawRow[] = [];
  let truncated = false;
  let skipped = false;
  let scan: Scan = {};
  db.exec('BEGIN');
  try {
    const sessionRows = db.all(
      `SELECT ${list(descriptor.session.columns)} FROM ${descriptor.session.table} WHERE ${descriptor.session.key} = ?`,
      [request.session],
    );
    for (const columns of sessionRows) out.push({ table: 'session', columns });
    for (const timed of [descriptor.messages, descriptor.parts]) {
      const kind = role(timed, descriptor);
      const field = kind === 'message' ? 'messages' : 'parts';
      const read = readTable(db, timed, kind, request, request.scan[field]);
      for (const row of read.rows) out.push(row);
      if (read.truncated) truncated = true;
      if (read.skipped) skipped = true;
      if (read.position !== undefined) scan = { ...scan, [field]: read.position };
    }
    if (request.openMessages.length > 0) {
      const names = request.openMessages;
      const open = (timed: RowsTimed, kind: 'message' | 'part'): void => {
        const order = kind === 'part' ? ` ORDER BY ${list(timed.key)}` : '';
        const rows = db.all(
          `SELECT ${list(timed.columns)} FROM ${timed.table} WHERE ${timed.session} = ? AND ${timed.parent} IN (${marks(names.length)})${order}`,
          [request.session, ...names],
        );
        for (const columns of rows) out.push({ table: kind, columns });
      };
      open(descriptor.messages, 'message');
      open(descriptor.parts, 'part');
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // the transaction is already over (the statement that failed ended it)
    }
    if (/no such (table|column)/iu.test(error instanceof Error ? error.message : String(error)))
      return { ok: false, reason: 'schema' };
    throw error;
  }
  return { ok: true, rows: out, truncated, scan, ...(skipped ? { skipped: true as const } : {}) };
}
