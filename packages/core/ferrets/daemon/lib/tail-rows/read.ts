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

/** The exact position of one row of a timed table: its time, then its key columns in order. */
export type ScanKey = readonly (string | number)[];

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
      /** The position of each table after this poll: the last row it took, or the one it was given when it took none. */
      readonly scan: Scan;
    }
  | { readonly ok: false; readonly reason: 'schema' };

const list = (names: readonly string[]): string => names.join(', ');
const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');
const role = (timed: RowsTimed, descriptor: RowsDescriptor): 'message' | 'part' =>
  timed === descriptor.messages ? 'message' : 'part';

/** The select for one page going forward: `(time, key…) > (?, …)` when there is a position, in order, for the session. */
function forwardSql(timed: RowsTimed, after: boolean, limit: number): string {
  const order = list([timed.time, ...timed.key]);
  const past = after ? ` AND (${order}) > (${marks(1 + timed.key.length)})` : '';
  return `SELECT ${list(timed.columns)} FROM ${timed.table} WHERE ${timed.session} = ? AND ${timed.time} >= ?${past} ORDER BY ${order} LIMIT ${limit}`;
}

/** The select for the overlap: the newest rows at or below the position, no older than the window, handed on oldest first. */
function overlapSql(timed: RowsTimed, limit: number): string {
  const order = list([timed.time, ...timed.key]);
  const descending = list([timed.time, ...timed.key].map(name => `${name} DESC`));
  return `SELECT ${list(timed.columns)} FROM ${timed.table} WHERE ${timed.session} = ? AND ${timed.time} >= ? AND (${order}) <= (${marks(1 + timed.key.length)}) ORDER BY ${descending} LIMIT ${limit}`;
}

/** The statements this reader can ever prepare, for a test that none names another table or `*`. */
export function statementsOf(descriptor: RowsDescriptor): readonly string[] {
  const { session, messages, parts } = descriptor;
  return [
    `SELECT ${list(session.columns)} FROM ${session.table} WHERE ${session.key} = ?`,
    forwardSql(messages, false, 1),
    forwardSql(messages, true, 1),
    overlapSql(messages, 1),
    forwardSql(parts, false, 1),
    forwardSql(parts, true, 1),
    overlapSql(parts, 1),
    `SELECT ${list(messages.columns)} FROM ${messages.table} WHERE ${messages.session} = ? AND ${messages.parent} IN (?)`,
    `SELECT ${list(parts.columns)} FROM ${parts.table} WHERE ${parts.session} = ? AND ${parts.parent} IN (?) ORDER BY ${list(parts.key)}`,
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
  ];
}

const positionOf = (timed: RowsTimed, row: Record<string, unknown>): ScanKey =>
  [row[timed.time], ...timed.key.map(name => row[name])] as ScanKey;

/** What one table's poll gave: its rows (overlap first, then forward), its new position, and whether the cap stopped it. */
function readTable(
  db: SqlReader,
  timed: RowsTimed,
  kind: 'message' | 'part',
  request: PollRequest,
  held: ScanKey | undefined,
): { readonly rows: RawRow[]; readonly position: ScanKey | undefined; readonly truncated: boolean } {
  const rows: RawRow[] = [];
  if (held !== undefined) {
    const from = Math.max(0, Number(held[0]) - request.overlapMs);
    const below = db.all(overlapSql(timed, request.overlapRows), [
      request.session,
      from,
      ...(held as (string | number)[]),
    ]);
    for (const columns of [...below].reverse()) rows.push({ table: kind, columns });
  }
  let position = held;
  let left = request.capRows;
  for (;;) {
    const take = Math.min(request.pageRows, left);
    if (take <= 0) return { rows, position, truncated: true };
    const page = db.all(
      forwardSql(timed, position !== undefined, take),
      position === undefined
        ? [request.session, 0]
        : [request.session, Number(position[0]), ...(position as (string | number)[])],
    );
    for (const columns of page) rows.push({ table: kind, columns });
    left -= page.length;
    if (page.length > 0) position = positionOf(timed, page[page.length - 1] as Record<string, unknown>);
    if (page.length < take) return { rows, position, truncated: false };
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
  return { ok: true, rows: out, truncated, scan };
}
