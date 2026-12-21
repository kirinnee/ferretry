/**
 * The Tail log's reader (FT-6). A read is `(ferret, epoch, v > n) ORDER BY v LIMIT 50`, answered by the unique index over
 * `(ferret, epoch, v)` and nothing else: no scan, no sort, at most 50 rows (the tests pin the query plan).
 *
 * What it costs, measured (S4, 30 ferrets sharing one 256 MiB table, rows of one ferret spread over many pages): WARM,
 * 70-81 us at p50 and 0.26-3.1 ms at p99; COLD (page cache dropped), 25-33 ms for the first read, because SQLite makes
 * many small reads where a segment file would make one. So no promise of "under 1 ms" is made here: warm is, cold is not.
 *
 * The resume point of a source reader is `resume()`: the offset stored in the NEWEST ROW, read back from the log. It is
 * never saved apart (S1, M: offset in the reader's own durable output is the one strategy with 0 lost and 0 duplicated).
 */
import type { WorkerDb, DbResult } from '@ferretry/kernel/worker-db';
import { err, ok } from '@ferretry/std';
import { z } from 'zod';
import type { FerretId, TailRecordKind, TailSearchQuery, TailVersion } from '../../../contract/index.ts';
import { PAGE_RECORDS, TAIL_LOG_FORMAT } from './schema.ts';

export interface TailLogRow {
  readonly version: TailVersion;
  readonly recordId: string;
  readonly kind: TailRecordKind;
  /** The record's UTF-8 JSON text, exactly as it was written. */
  readonly body: string;
  readonly atMs: number;
  /** Where in the source this record ends. */
  readonly sourceOffset: number;
  /** The row is stored but too big for the store to carry in one answer: `body` is empty and only its place is told. */
  readonly oversize?: true;
}

/** A page of records after a version. `gapBefore`: records right after `after` are gone (kept-size retention swept them). */
export interface TailLogPage {
  readonly rows: readonly TailLogRow[];
  readonly gapBefore: boolean;
}

/**
 * What lies below the oldest row of an earlier page. `more`: rows to read. `start`: this is where the log begins, its very
 * first record. `gone`: nothing is below, but the log does not begin at its first record (retention swept the older rows, or a
 * format rebuild deleted them): that is NOT "the beginning", and a reader says so.
 */
export type TailLogBelow = 'more' | 'start' | 'gone';

/** The rows before a version: the newest of them, oldest first. */
export interface TailLogEarlier {
  readonly rows: readonly TailLogRow[];
  readonly below: TailLogBelow;
}

/** A ferret's head: its newest version, its registers and translator cursors (JSON text) and the body bytes it holds. */
export interface TailLogHead {
  readonly version: TailVersion;
  readonly registers: string;
  readonly cursors: string;
  readonly bytes: number;
}

/** The rows around the line that starts at a place: `hit` is the first record of that line (`undefined`: the place is not in the log). */
export interface TailLogAround {
  /** Oldest first: the rows below the hit, the hit and every row of its line, and the rows above. */
  readonly rows: readonly TailLogRow[];
  readonly hit: string | undefined;
  readonly below: TailLogBelow;
  /** `more`: rows newer than the last one given exist; `head`: the last one given is the newest. */
  readonly above: 'more' | 'head';
}

/** The rows after a version. */
export interface TailLogLater {
  readonly rows: readonly TailLogRow[];
  readonly above: 'more' | 'head';
}

/** One bounded look through a ferret's log for rows that may hold some words: newest first. */
export interface TailLogSearch {
  /** The rows of the look that may hold the words (a cheap text test only: the caller decides), NEWEST first, at most {@link SEARCH_HITS}. */
  readonly rows: readonly TailLogRow[];
  /** The version the next look starts below; `null`: the log's start (or what retention kept) was reached. */
  readonly more: TailVersion | null;
  /** How many rows the look went through. */
  readonly scanned: number;
}

/** The most rows one look goes through, the most body bytes it weighs (the first row is always taken) and the most rows it gives back. */
export const SEARCH_ROWS = 2_000;
export const SEARCH_BYTES = 8 * 1024 * 1024;
export const SEARCH_HITS = 50;

/**
 * What the read-time redaction writes over a secret: a run of `*`, or a `[secret:NAME]` marker (an unfinished one at the end of the
 * query too: it may be a marker still being typed). The stored body holds the raw value, so none of it can be searched for in SQL.
 */
const MASKS = /\*+|\[secret:[^\]\n]*(?:\]|$)/gu;

/**
 * The text a row's body must hold for the row to MAY hold `text`: the body is JSON text, so the needle is the query lower-cased
 * and JSON-escaped. SQLite folds ASCII case only, so a query with other letters is narrowed by its longest run of 3 or more ASCII
 * characters, or by nothing; a mask in the query (`*` run, `[secret:NAME]`) ends a run the same way. It can only keep too many rows, never drop a real hit: the caller's matcher folds an ASCII letter by
 * its ASCII case only (the Conversation daemon's `searchPattern`: no Unicode fold of `k`/`s` to the Kelvin sign or long s), so a row
 * it accepts always holds the ASCII run as SQLite folds it. A caller that matched more than that would lose hits here.
 */
// read-scoped: none — a pure narrowing of the query to a prefilter string; it reads no stored text
export function searchNeedle(text: string): string | undefined {
  // A mask in the query (a run of `*`, or a `[secret:NAME]` marker) is not in the stored body, which is raw: it ends a run like a letter
  // beyond ASCII does, so the needle is only ever made of unmasked text. (`\u0080` stands for any breaker.)
  const broken = text.replace(MASKS, '\u0080');
  // The runs of ASCII characters of the query, in order (a code unit above 127 ends one).
  const runs: string[] = [];
  let run = '';
  for (const unit of broken) {
    if (unit.charCodeAt(0) <= 0x7f && unit.length === 1) run += unit;
    else {
      runs.push(run);
      run = '';
    }
  }
  runs.push(run);
  const ascii = runs.length === 1;
  const part = ascii ? broken : runs.reduce((best, each) => (each.length > best.length ? each : best), '');
  if (part === '' || (!ascii && part.length < 3)) return undefined;
  return JSON.stringify(part.toLowerCase()).slice(1, -1);
}

export interface TailLogReader {
  /** Up to 50 records of `epoch` after version `after` (0 = from the start). */
  page(ferret: FerretId, epoch: number, after: number): Promise<DbResult<TailLogPage>>;
  /**
   * Up to `max` (at most 50) records BEFORE a version, across epochs: the newest of them, listed oldest first. No version asks
   * for the newest. A version above the head is the head. A row too big to carry alone is returned without its body, marked.
   */
  before(ferret: FerretId, before: TailVersion | undefined, max: number): Promise<DbResult<TailLogEarlier>>;
  /**
   * The line of file `identity` that STARTS at byte `start`, with up to `before` rows below it and `after` rows above. By
   * (ferret, identity, start): offsets repeat in every file of a ferret, and the file is named, never guessed.
   */
  around(
    ferret: FerretId,
    identity: string,
    start: number,
    before: number,
    after: number,
  ): Promise<DbResult<TailLogAround>>;
  /**
   * Up to `max` (at most 50) records AFTER a version, across epochs, oldest first: the mirror image of {@link TailLogReader.before}
   * on the same index. `above`: `more` when newer rows exist beyond the ones given.
   */
  after(ferret: FerretId, after: TailVersion, max: number): Promise<DbResult<TailLogLater>>;
  /**
   * One bounded look through the ferret's rows BELOW a version (none: from the newest), newest first: at most {@link SEARCH_ROWS} rows
   * or {@link SEARCH_BYTES} of bodies, whichever comes first, at most {@link SEARCH_HITS} rows given back (those that may hold the words
   * and are of one of the kinds). Sized by the `size` column: no body is read to size the look.
   */
  search(ferret: FerretId, query: TailSearchQuery): Promise<DbResult<TailLogSearch>>;
  /**
   * The record `recordId` with up to `before` rows below it and `after` above: `hit` is its id, or `undefined` (and no rows) when that
   * id was never stored for this ferret: never the nearest row.
   */
  aroundRecord(ferret: FerretId, recordId: string, before: number, after: number): Promise<DbResult<TailLogAround>>;
  /** Where one record sits (its version), without its body; `undefined` when that id was never stored for this ferret. */
  placeOf(ferret: FerretId, recordId: string): Promise<DbResult<TailVersion | undefined>>;
  /** The stored row of one record id; `undefined` when that id was never stored for this ferret. */
  byId(ferret: FerretId, recordId: string): Promise<DbResult<TailLogRow | undefined>>;
  head(ferret: FerretId): Promise<DbResult<TailLogHead | undefined>>;
  /** Where a source reader resumes: the offset and version of the ferret's newest row; `undefined` when it has none. */
  resume(
    ferret: FerretId,
  ): Promise<DbResult<{ readonly sourceOffset: number; readonly version: TailVersion } | undefined>>;
}

const count = z.number().int().nonnegative();
const RowShape = z.object({
  epoch: count,
  v: count,
  record_id: z.string(),
  kind: z.enum(['assistant-text', 'tool-call', 'tool-result', 'user', 'turn', 'error', 'note']),
  body: z.string(),
  at: count,
  src_offset: count,
});
const CursorShape = z.object({ epoch: count, v: count });
const HeadShape = z.object({ epoch: count, v: count, registers: z.string(), cursors: z.string(), bytes: count });
const ResumeShape = z.object({ epoch: count, v: count, src_offset: count });

const PAGE_SQL = `SELECT epoch, v, record_id, kind, CAST(body AS TEXT) AS body, at, src_offset FROM tail_log
  WHERE ferret = ? AND epoch = ? AND v > ?
  AND EXISTS (SELECT 1 FROM tail_view WHERE ferret = tail_log.ferret AND format = ${TAIL_LOG_FORMAT})
  ORDER BY v LIMIT ?`;

const FORMAT_OK = `EXISTS (SELECT 1 FROM tail_view WHERE ferret = tail_log.ferret AND format = ${TAIL_LOG_FORMAT})`;
const COLUMNS = 'epoch, v, record_id, kind, at, src_offset';
/** The rows below a version, newest first, by the unique (ferret, epoch, v) index walked backwards. */
const BEFORE_SQL = `SELECT ${COLUMNS}, CAST(body AS TEXT) AS body FROM tail_log
  WHERE ferret = ? AND (epoch, v) < (?, ?) AND ${FORMAT_OK}
  ORDER BY epoch DESC, v DESC LIMIT ?`;
/** The same row's place, with no body: what a row too big to carry is told as. */
const BEFORE_PLACE_SQL = `SELECT ${COLUMNS}, '' AS body FROM tail_log
  WHERE ferret = ? AND (epoch, v) < (?, ?) AND ${FORMAT_OK}
  ORDER BY epoch DESC, v DESC LIMIT 1`;
/** Every row of the line that starts at a place (a line can give several rows), oldest first, by the place's own index. */
const GROUP_SQL = `SELECT ${COLUMNS}, CAST(body AS TEXT) AS body FROM tail_log
  WHERE ferret = ? AND src_identity = ? AND src_start = ? AND ${FORMAT_OK} ORDER BY g LIMIT ?`;
const GROUP_PLACE_SQL = `SELECT ${COLUMNS}, '' AS body FROM tail_log
  WHERE ferret = ? AND src_identity = ? AND src_start = ? AND ${FORMAT_OK} ORDER BY g LIMIT 1`;
/** Whether the line at a place has a row newer than a version. */
const GROUP_MORE_SQL = `SELECT 1 AS one FROM tail_log
  WHERE ferret = ? AND src_identity = ? AND src_start = ? AND (epoch, v) > (?, ?) AND ${FORMAT_OK} LIMIT 1`;
/** Whether any row of the ferret is newer than a version. */
const NEWER_SQL = `SELECT 1 AS one FROM tail_log WHERE ferret = ? AND (epoch, v) > (?, ?) AND ${FORMAT_OK} LIMIT 1`;
/** The rows above a version, oldest first, by the same unique index walked forwards. */
const AFTER_SQL = `SELECT ${COLUMNS}, CAST(body AS TEXT) AS body FROM tail_log
  WHERE ferret = ? AND (epoch, v) > (?, ?) AND ${FORMAT_OK}
  ORDER BY epoch, v LIMIT ?`;
const AFTER_PLACE_SQL = `SELECT ${COLUMNS}, '' AS body FROM tail_log
  WHERE ferret = ? AND (epoch, v) > (?, ?) AND ${FORMAT_OK}
  ORDER BY epoch, v LIMIT 1`;
const BELOW_SQL = `SELECT 1 AS one FROM tail_log WHERE ferret = ? AND (epoch, v) < (?, ?) AND ${FORMAT_OK} LIMIT 1`;
const OLDEST_SQL = `SELECT epoch, v FROM tail_log WHERE ferret = ? AND ${FORMAT_OK} ORDER BY epoch, v LIMIT 1`;
const BY_ID_SQL = `SELECT ${COLUMNS}, CAST(body AS TEXT) AS body FROM tail_log WHERE ferret = ? AND record_id = ? AND ${FORMAT_OK}`;
const BY_ID_PLACE_SQL = `SELECT ${COLUMNS}, '' AS body FROM tail_log WHERE ferret = ? AND record_id = ? AND ${FORMAT_OK}`;
/** The oldest row of the look below a version (2,000 rows, 8 MiB: the first row is always in) and how many rows the look holds. */
const WINDOW_SQL = `SELECT epoch, v, n FROM (
    SELECT epoch, v, size, ROW_NUMBER() OVER (ORDER BY epoch DESC, v DESC) AS n,
      SUM(size) OVER (ORDER BY epoch DESC, v DESC) AS acc
    FROM (SELECT epoch, v, size FROM tail_log WHERE ferret = ? AND (epoch, v) < (?, ?) AND ${FORMAT_OK}
      ORDER BY epoch DESC, v DESC LIMIT ${SEARCH_ROWS}))
  WHERE acc <= ${SEARCH_BYTES} OR n = 1 ORDER BY n DESC LIMIT 1`;
/** How many rows lie from a version up to (not including) another: what a look that stopped at its last hit went through. */
const SCANNED_SQL = `SELECT COUNT(*) AS c FROM tail_log WHERE ferret = ? AND (epoch, v) >= (?, ?) AND (epoch, v) < (?, ?) AND ${FORMAT_OK}`;
const CountShape = z.object({ c: count });
const WindowShape = z.object({ epoch: count, v: count, n: count });
/** The rows of a look that may hold the words, newest first; the body is the last column asked for, `?` of the limit is the last parameter. */
const hitSql = (kinds: number, needled: boolean, body: string, limit: string): string =>
  `SELECT ${COLUMNS}, ${body} AS body FROM tail_log
  WHERE ferret = ? AND (epoch, v) >= (?, ?) AND (epoch, v) < (?, ?) AND kind IN (${Array.from({ length: kinds }, () => '?').join(', ')})
  ${needled ? 'AND instr(lower(CAST(body AS TEXT)), ?) > 0' : ''} AND ${FORMAT_OK}
  ORDER BY epoch DESC, v DESC LIMIT ${limit}`;
/** No version at all: above every epoch and every sequence the log can hold. */
const TOP = Number.MAX_SAFE_INTEGER;

const rowOf = (row: z.infer<typeof RowShape>, oversize: boolean): TailLogRow => ({
  version: { epoch: row.epoch, seq: row.v },
  recordId: row.record_id,
  kind: row.kind,
  body: row.body,
  atMs: row.at,
  sourceOffset: row.src_offset,
  ...(oversize ? { oversize: true as const } : {}),
});

const unreadable = (what: string) =>
  err({ kind: 'failed' as const, message: `the tail log has an unreadable ${what}` });

/** The most rows of one line an `around` answer carries as its hit: a page's worth. */
const GROUP_MAX = PAGE_RECORDS;

export function createTailLogReader(db: Pick<WorkerDb, 'page' | 'read'>): TailLogReader {
  const reader = build(db);
  return {
    ...reader,
    after: async (ferret, after, max) => {
      const limit = Math.max(1, Math.min(PAGE_RECORDS, Math.floor(max)));
      return await rowsAbove(db, ferret, after, limit);
    },
    // read-scoped: none — hands raw rows to the Conversation daemon, which masks every one before it matches or shows text; the host reader never shows text
    search: async (ferret, query) => {
      const at = query.before ?? { epoch: TOP, seq: TOP };
      const window = await db.read<unknown>(WINDOW_SQL, [ferret, at.epoch, at.seq]);
      if (!window.ok) return window;
      const [edge] = window.value;
      if (edge === undefined) return ok({ rows: [], more: null, scanned: 0 });
      const oldest = WindowShape.safeParse(edge);
      if (!oldest.success) return unreadable('row');
      const needle = searchNeedle(query.text);
      const kinds = [...query.kinds];
      const params = [
        ferret,
        oldest.data.epoch,
        oldest.data.v,
        at.epoch,
        at.seq,
        ...kinds,
        ...(needle === undefined ? [] : [needle]),
      ];
      const found = await carried(
        db,
        hitSql(kinds.length, needle !== undefined, 'CAST(body AS TEXT)', '?'),
        hitSql(kinds.length, needle !== undefined, "''", '1'),
        params,
        SEARCH_HITS + 1,
      );
      if (!found.ok) return found;
      const capped = found.value.rows.length > SEARCH_HITS;
      const rows = found.value.rows.slice(0, SEARCH_HITS);
      const last = rows.at(-1);
      // Rows the look did not give back (too many hits, or too much to carry) are the next look's: it starts below the last row given.
      if ((capped || found.value.limited) && last !== undefined) {
        // The scan got as far as the last hit: what was scanned is the rows from the newest down to it.
        const scanned = await db.read<unknown>(SCANNED_SQL, [
          ferret,
          last.version.epoch,
          last.version.seq,
          at.epoch,
          at.seq,
        ]);
        if (!scanned.ok) return scanned;
        const counted = CountShape.safeParse(scanned.value[0]);
        if (!counted.success) return unreadable('row');
        return ok({ rows, more: last.version, scanned: Math.min(oldest.data.n, counted.data.c) });
      }
      const probe = await db.read<unknown>(BELOW_SQL, [ferret, oldest.data.epoch, oldest.data.v]);
      if (!probe.ok) return probe;
      return ok({
        rows,
        more: probe.value.length > 0 ? { epoch: oldest.data.epoch, seq: oldest.data.v } : null,
        scanned: oldest.data.n,
      });
    },
    aroundRecord: async (ferret, recordId, before, after) => {
      const found = await reader.byId(ferret, recordId);
      if (!found.ok) return found;
      const row = found.value;
      if (row === undefined) return ok({ rows: [], hit: undefined, below: 'start' as const, above: 'head' as const });
      const earlier = await reader.before(ferret, row.version, Math.max(0, before));
      if (!earlier.ok) return earlier;
      const later = await rowsAbove(db, ferret, row.version, Math.max(0, Math.min(PAGE_RECORDS, Math.floor(after))));
      if (!later.ok) return later;
      return ok({
        rows: [...earlier.value.rows, row, ...later.value.rows],
        hit: row.recordId,
        below: earlier.value.below,
        above: later.value.above,
      });
    },
    around: async (ferret, identity, start, before, after) => {
      const found = await carried(db, GROUP_SQL, GROUP_PLACE_SQL, [ferret, identity, start], GROUP_MAX + 1);
      if (!found.ok) return found;
      const [first] = found.value.rows;
      if (first === undefined) return ok({ rows: [], hit: undefined, below: 'start' as const, above: 'head' as const });
      // The hit is the WHOLE line (every row it gave, up to a page's worth); where it is cut, nothing above it is given.
      const group = found.value.rows.slice(0, GROUP_MAX);
      const last = group[group.length - 1] as TailLogRow;
      let cut = found.value.rows.length > GROUP_MAX;
      if (!cut && found.value.limited) {
        const more = await db.read<unknown>(GROUP_MORE_SQL, [
          ferret,
          identity,
          start,
          last.version.epoch,
          last.version.seq,
        ]);
        if (!more.ok) return more;
        cut = more.value.length > 0;
      }
      const earlier = await reader.before(ferret, first.version, Math.max(0, before));
      if (!earlier.ok) return earlier;
      if (cut)
        return ok({
          rows: [...earlier.value.rows, ...group],
          hit: first.recordId,
          below: earlier.value.below,
          above: 'more' as const,
        });
      const later = await rowsAbove(db, ferret, last.version, Math.max(0, Math.min(PAGE_RECORDS, Math.floor(after))));
      if (!later.ok) return later;
      return ok({
        rows: [...earlier.value.rows, ...group, ...later.value.rows],
        hit: first.recordId,
        below: earlier.value.below,
        above: later.value.above,
      });
    },
  };
}

interface Carried {
  readonly rows: readonly TailLogRow[];
  /** The store would not carry the page asked for: it was asked again with fewer rows (or stands in as one oversize row). */
  readonly limited: boolean;
}

/** A page the worker will not carry in one answer is asked for again with half the rows, down to one; a row that cannot be carried stands in without its body. */
async function carried(
  db: Pick<WorkerDb, 'page' | 'read'>,
  sql: string,
  placeSql: string,
  params: readonly unknown[],
  limit: number,
): Promise<DbResult<Carried>> {
  let limited = false;
  const ask = async (
    size: number,
  ): Promise<DbResult<{ readonly rows: readonly unknown[]; readonly oversize: boolean }>> => {
    const result = await db.page<unknown>(sql, [...params, size]);
    if (result.ok) return ok({ rows: result.value, oversize: false });
    if (result.error.kind !== 'too-large') return result;
    limited = true;
    if (size > 1) return await ask(Math.floor(size / 2));
    const place = await db.read<unknown>(placeSql, params);
    return place.ok ? ok({ rows: place.value, oversize: true }) : place;
  };
  const asked = await ask(limit);
  if (!asked.ok) return asked;
  const parsed = z.array(RowShape).safeParse(asked.value.rows);
  return parsed.success
    ? ok({ rows: parsed.data.map(row => rowOf(row, asked.value.oversize)), limited })
    : unreadable('record');
}

/**
 * Up to `count` rows above a version, oldest first, and whether newer ones exist. `above` is NEVER `head` because a read stopped for
 * bytes: when the store made the page smaller, the version index is asked for a newer row after the last one given.
 */
async function rowsAbove(
  db: Pick<WorkerDb, 'page' | 'read'>,
  ferret: FerretId,
  at: TailVersion,
  count: number,
): Promise<DbResult<TailLogLater>> {
  const found = await carried(db, AFTER_SQL, AFTER_PLACE_SQL, [ferret, at.epoch, at.seq], count + 1);
  if (!found.ok) return found;
  const rows = found.value.rows.slice(0, count);
  if (found.value.rows.length > count) return ok({ rows, above: 'more' as const });
  if (!found.value.limited) return ok({ rows, above: 'head' as const });
  const from = rows.at(-1)?.version ?? at;
  const newer = await db.read<unknown>(NEWER_SQL, [ferret, from.epoch, from.seq]);
  if (!newer.ok) return newer;
  return ok({ rows, above: newer.value.length > 0 ? ('more' as const) : ('head' as const) });
}

function build(
  db: Pick<WorkerDb, 'page' | 'read'>,
): Omit<TailLogReader, 'around' | 'after' | 'search' | 'aroundRecord'> {
  /**
   * A page the worker will not carry in one answer is asked for again with half the rows, down to one. The answer is the
   * rows, or `too-large` for ONE row (the caller tells it as an oversize row); any other failure is the store's own.
   */
  const rowsFor = async (
    sql: string,
    params: readonly unknown[],
    limit: number,
  ): Promise<DbResult<DbResult<readonly unknown[]>>> => {
    const result = await db.page<unknown>(sql, params);
    if (result.ok) return ok(result);
    if (result.error.kind !== 'too-large') return result;
    if (limit <= 1) return ok(result);
    return await rowsFor(sql, [...params.slice(0, -1), Math.floor(limit / 2)], Math.floor(limit / 2));
  };
  /** A page the worker will not carry in one answer (256 KiB) is asked for again with fewer rows; one row always fits. */
  const rowsOf = async (
    ferret: FerretId,
    epoch: number,
    after: number,
    limit: number,
  ): Promise<DbResult<readonly unknown[]>> => {
    const result = await db.page<unknown>(PAGE_SQL, [ferret, epoch, after, limit]);
    if (result.ok || result.error.kind !== 'too-large' || limit <= 1) return result;
    return await rowsOf(ferret, epoch, after, Math.floor(limit / 2));
  };
  return {
    before: async (ferret, before, max) => {
      const at = before ?? { epoch: TOP, seq: TOP };
      const limit = Math.max(1, Math.min(PAGE_RECORDS, Math.floor(max)));
      const params = [ferret, at.epoch, at.seq] as const;
      const asked = await rowsFor(BEFORE_SQL, [...params, limit], limit);
      if (!asked.ok) return asked;
      let found = asked.value;
      let oversize = false;
      // One row the store will not carry alone: its place is read without its body, so a page can step over it.
      if (!found.ok && found.error.kind === 'too-large') {
        const place = await db.read<unknown>(BEFORE_PLACE_SQL, params);
        if (!place.ok) return place;
        found = ok(place.value);
        oversize = true;
      }
      if (!found.ok) return found;
      const parsed = z.array(RowShape).safeParse(found.value);
      if (!parsed.success) return unreadable('record');
      const rows = parsed.data.map(row => rowOf(row, oversize)).reverse();
      const oldest = rows[0];
      if (oldest?.version.epoch === 1 && oldest.version.seq === 1) return ok({ rows, below: 'start' as const });
      if (oldest !== undefined) {
        const probe = await db.read<unknown>(BELOW_SQL, [ferret, oldest.version.epoch, oldest.version.seq]);
        if (!probe.ok) return probe;
        return ok({ rows, below: probe.value.length > 0 ? ('more' as const) : ('gone' as const) });
      }
      // No row below the cursor: the log either holds nothing or begins at its first record, or the rows below are gone.
      const first = await db.read<unknown>(OLDEST_SQL, [ferret]);
      if (!first.ok) return first;
      const [row] = first.value;
      if (row === undefined) return ok({ rows, below: 'start' as const });
      const place = CursorShape.safeParse(row);
      if (!place.success) return unreadable('row');
      return ok({ rows, below: place.data.epoch === 1 && place.data.v === 1 ? ('start' as const) : ('gone' as const) });
    },
    placeOf: async (ferret, recordId) => {
      const found = await db.read<unknown>(BY_ID_PLACE_SQL, [ferret, recordId]);
      if (!found.ok) return found;
      const [row] = found.value;
      if (row === undefined) return ok(undefined);
      const parsed = RowShape.safeParse(row);
      return parsed.success ? ok({ epoch: parsed.data.epoch, seq: parsed.data.v }) : unreadable('row');
    },
    byId: async (ferret, recordId) => {
      const found = await db.read<unknown>(BY_ID_SQL, [ferret, recordId]);
      const oversize = !found.ok && found.error.kind === 'too-large';
      const result = oversize ? await db.read<unknown>(BY_ID_PLACE_SQL, [ferret, recordId]) : found;
      if (!result.ok) return result;
      const [row] = result.value;
      if (row === undefined) return ok(undefined);
      const parsed = RowShape.safeParse(row);
      return parsed.success ? ok(rowOf(parsed.data, oversize)) : unreadable('row');
    },
    page: async (ferret, epoch, after) => {
      const result = await rowsOf(ferret, epoch, after, PAGE_RECORDS);
      if (!result.ok) return result;
      const parsed = z.array(RowShape).safeParse(result.value);
      if (!parsed.success) return unreadable('record');
      const rows: TailLogRow[] = parsed.data.map(row => ({
        version: { epoch: row.epoch, seq: row.v },
        recordId: row.record_id,
        kind: row.kind,
        body: row.body,
        atMs: row.at,
        sourceOffset: row.src_offset,
      }));
      const first = rows[0];
      if (first !== undefined) return ok({ rows, gapBefore: first.version.seq > after + 1 });
      // Nothing after `after`: either it is the head, or everything after it was swept.
      const head = await readHead(db, ferret);
      if (!head.ok) return head;
      const swept = head.value !== undefined && head.value.version.epoch === epoch && head.value.version.seq > after;
      return ok({ rows, gapBefore: swept });
    },
    head: async ferret => await readHead(db, ferret),
    resume: async ferret => {
      const result = await db.read<unknown>(
        `SELECT epoch, v, src_offset FROM tail_log WHERE ferret = ?
          AND EXISTS (SELECT 1 FROM tail_view WHERE ferret = tail_log.ferret AND format = ${TAIL_LOG_FORMAT})
          ORDER BY g DESC LIMIT 1`,
        [ferret],
      );
      if (!result.ok) return result;
      const [row] = result.value;
      if (row === undefined) return ok(undefined);
      const parsed = ResumeShape.safeParse(row);
      return parsed.success
        ? ok({ sourceOffset: parsed.data.src_offset, version: { epoch: parsed.data.epoch, seq: parsed.data.v } })
        : unreadable('row');
    },
  };
}

async function readHead(db: Pick<WorkerDb, 'read'>, ferret: FerretId): Promise<DbResult<TailLogHead | undefined>> {
  const result = await db.read<unknown>(
    `SELECT epoch, v, registers, cursors, bytes FROM tail_view WHERE ferret = ? AND format = ${TAIL_LOG_FORMAT} LIMIT 1`,
    [ferret],
  );
  if (!result.ok) return result;
  const [row] = result.value;
  if (row === undefined) return ok(undefined);
  const parsed = HeadShape.safeParse(row);
  return parsed.success
    ? ok({
        version: { epoch: parsed.data.epoch, seq: parsed.data.v },
        registers: parsed.data.registers,
        cursors: parsed.data.cursors,
        bytes: parsed.data.bytes,
      })
    : unreadable('head');
}
