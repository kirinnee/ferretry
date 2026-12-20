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
import type { FerretId, TailRecordKind, TailVersion } from '../../../contract/index.ts';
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
}

/** A page of records after a version. `gapBefore`: records right after `after` are gone (kept-size retention swept them). */
export interface TailLogPage {
  readonly rows: readonly TailLogRow[];
  readonly gapBefore: boolean;
}

/** A ferret's head: its newest version, its registers and translator cursors (JSON text) and the body bytes it holds. */
export interface TailLogHead {
  readonly version: TailVersion;
  readonly registers: string;
  readonly cursors: string;
  readonly bytes: number;
}

export interface TailLogReader {
  /** Up to 50 records of `epoch` after version `after` (0 = from the start). */
  page(ferret: FerretId, epoch: number, after: number): Promise<DbResult<TailLogPage>>;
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
const HeadShape = z.object({ epoch: count, v: count, registers: z.string(), cursors: z.string(), bytes: count });
const ResumeShape = z.object({ epoch: count, v: count, src_offset: count });

const PAGE_SQL = `SELECT epoch, v, record_id, kind, CAST(body AS TEXT) AS body, at, src_offset FROM tail_log
  WHERE ferret = ? AND epoch = ? AND v > ?
  AND EXISTS (SELECT 1 FROM tail_view WHERE ferret = tail_log.ferret AND format = ${TAIL_LOG_FORMAT})
  ORDER BY v LIMIT ?`;

const unreadable = (what: string) =>
  err({ kind: 'failed' as const, message: `the tail log has an unreadable ${what}` });

export function createTailLogReader(db: Pick<WorkerDb, 'page' | 'read'>): TailLogReader {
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
