/**
 * ONE POLL OF A DATABASE-BACKED CONVERSATION: the named columns of the session's rows, read in ONE read transaction and handed on as
 * raw rows. Pure over a small `SqlReader`, so it is the same code under a worker, a test and a recording wrapper.
 *
 *   - ONE transaction for every select of a poll (`BEGIN` … `COMMIT`, ended at once): a part is never read in a state its message
 *     row has already moved past, and a long read never holds back the owner's checkpoints.
 *   - OVERLAP: rows are read from `mark − overlapMs`, so a commit that lands late, or a clock that steps back, loses nothing; the
 *     translator and the log drop what they already know.
 *   - KEYSET: rows are read in `(time, key…)` order a page at a time, each page after the last row of the one before, so any
 *     number of rows in one millisecond is passed; a poll stops at `cap` rows and says it was `truncated`.
 *   - The OPEN messages named by the translator's cursor are read by key (the message and all its parts), whatever their time.
 *   - Named columns only, from a descriptor whose identifiers are plain words; the only tables are the descriptor's three.
 */
import type { RawRow, RowsDescriptor, RowsTimed } from '../../../contract/index.ts';
import { badIdentifier } from './descriptor.ts';

export interface SqlReader {
  all(sql: string, params: readonly (string | number)[]): readonly Record<string, unknown>[];
  exec(sql: string): void;
}

export interface PollRequest {
  readonly session: string;
  /** The greatest `time_updated` the translator has taken. */
  readonly mark: number;
  readonly overlapMs: number;
  /** The messages the translator keeps open: read by key, with every part. */
  readonly openMessages: readonly string[];
  readonly pageRows: number;
  readonly capRows: number;
}

export type PollRead =
  | {
      readonly ok: true;
      readonly rows: readonly RawRow[];
      /** The poll stopped at the cap: more rows wait, and the next poll goes on from what was delivered. */
      readonly truncated: boolean;
    }
  | { readonly ok: false; readonly reason: 'schema' };

const quote = (name: string): string => name;
const list = (names: readonly string[]): string => names.map(quote).join(', ');
const marks = (count: number): string => Array.from({ length: count }, () => '?').join(', ');
const role = (timed: RowsTimed, descriptor: RowsDescriptor): 'message' | 'part' =>
  timed === descriptor.messages ? 'message' : 'part';

/** The select for one page of a timed table: `(time, key…) > (?, …)`, in that order, for the session, `limit` rows. */
function pageSql(timed: RowsTimed, first: boolean, limit: number): string {
  const order = list([timed.time, ...timed.key]);
  const after = first ? '' : ` AND (${order}) > (${marks(1 + timed.key.length)})`;
  return `SELECT ${list(timed.columns)} FROM ${timed.table} WHERE ${timed.session} = ? AND ${timed.time} >= ?${after} ORDER BY ${order} LIMIT ${limit}`;
}

/** The statements this reader can ever prepare, for a test that none names another table or `*`. */
export function statementsOf(descriptor: RowsDescriptor): readonly string[] {
  const { session, messages, parts } = descriptor;
  return [
    `SELECT ${list(session.columns)} FROM ${session.table} WHERE ${session.key} = ?`,
    pageSql(messages, true, 1),
    pageSql(messages, false, 1),
    pageSql(parts, true, 1),
    pageSql(parts, false, 1),
    `SELECT ${list(messages.columns)} FROM ${messages.table} WHERE ${messages.session} = ? AND ${messages.parent} IN (?)`,
    `SELECT ${list(parts.columns)} FROM ${parts.table} WHERE ${parts.session} = ? AND ${parts.parent} IN (?) ORDER BY ${list(parts.key)}`,
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
  ];
}

function readTimed(
  db: SqlReader,
  timed: RowsTimed,
  request: PollRequest,
  from: number,
  out: RawRow[],
  kind: 'message' | 'part',
  budget: { left: number },
): boolean {
  let last: readonly unknown[] | undefined;
  for (;;) {
    const take = Math.min(request.pageRows, budget.left);
    if (take <= 0) return true;
    const rows = db.all(
      pageSql(timed, last === undefined, take),
      last === undefined ? [request.session, from] : [request.session, from, ...(last as (string | number)[])],
    );
    for (const columns of rows) out.push({ table: kind, columns });
    budget.left -= rows.length;
    if (rows.length < take) return false;
    const end = rows[rows.length - 1] as Record<string, unknown>;
    last = [end[timed.time], ...timed.key.map(name => end[name])];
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
  const budget = { left: request.capRows };
  let truncated = false;
  db.exec('BEGIN');
  try {
    const sessionRows = db.all(
      `SELECT ${list(descriptor.session.columns)} FROM ${descriptor.session.table} WHERE ${descriptor.session.key} = ?`,
      [request.session],
    );
    for (const columns of sessionRows) out.push({ table: 'session', columns });
    const from = Math.max(0, request.mark - request.overlapMs);
    for (const timed of [descriptor.messages, descriptor.parts]) {
      if (readTimed(db, timed, request, from, out, role(timed, descriptor), budget)) truncated = true;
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
  return { ok: true, rows: out, truncated };
}
