/**
 * The Tail log's retention (FT-6, N3): a ferret keeps `RETAIN_BYTES` (256 MiB) of record bodies; past it the OLDEST rows go.
 * A sweep is chunked, one transaction per `SWEEP_CHUNK` rows, and yields to the event loop between chunks, like the
 * worker database's own sweep. A reader that asks for what went is told `gapBefore` (reader.ts), never given a silent hole.
 * The head row's `bytes` is the running total, kept by the writer in the batch's own transaction, so "is this ferret over?"
 * is one row, never a scan. It runs when the host decides (FT-7b: after a batch, or on a timer); nothing here schedules it.
 */
import type { Clock } from '@ferretry/kernel/contract';
import { type DbResult, SELF_CALLER, type WorkerDb, requestDigest } from '@ferretry/kernel/worker-db';
import { err, milliseconds, ok } from '@ferretry/std';
import { z } from 'zod';
import type { FerretId } from '../../../contract/index.ts';
import { RETAIN_BYTES } from './schema.ts';

/** Rows one sweep transaction removes (the same bound as the worker database's own sweep). */
export const SWEEP_CHUNK = 500;

export interface TailLogRetention {
  /** Brings one ferret to its kept size; the body bytes freed. */
  sweep(ferret: FerretId): Promise<DbResult<number>>;
  /** Sweeps every ferret that is over; the body bytes freed. */
  sweepAll(): Promise<DbResult<number>>;
}

export interface TailLogRetentionDeps {
  readonly db: Pick<WorkerDb, 'page' | 'read' | 'mutate'>;
  readonly clock: Pick<Clock, 'sleep'>;
  readonly retainBytes?: number;
  readonly chunk?: number;
}

const HeldShape = z.object({ bytes: z.number().int().nonnegative() });
const RowShape = z.object({ g: z.number().int(), size: z.number().int().nonnegative() });
const FerretShape = z.object({ ferret: z.string() });

const unreadable = (what: string) =>
  err({ kind: 'failed' as const, message: `the tail log has an unreadable ${what}` });

export function createTailLogRetention(deps: TailLogRetentionDeps): TailLogRetention {
  const retain = deps.retainBytes ?? RETAIN_BYTES;
  const chunk = deps.chunk ?? SWEEP_CHUNK;
  // A second sweep of one ferret at once would count the same rows twice: one at a time.
  const sweeping = new Set<string>();

  /** The oldest rows of one ferret that free at least `excess` bytes (or a whole chunk), and what they free. */
  const oldest = async (
    ferret: FerretId,
    excess: number,
  ): Promise<DbResult<{ upTo: number; rows: number; freed: number } | undefined>> => {
    const result = await deps.db.page<unknown>('SELECT g, size FROM tail_log WHERE ferret = ? ORDER BY g LIMIT ?', [
      ferret,
      chunk,
    ]);
    if (!result.ok) return result;
    const parsed = z.array(RowShape).safeParse(result.value);
    if (!parsed.success) return unreadable('row');
    let freed = 0;
    let rows = 0;
    let upTo = 0;
    for (const row of parsed.data) {
      if (freed >= excess) break;
      freed += row.size;
      rows += 1;
      upTo = row.g;
    }
    return ok(rows === 0 ? undefined : { upTo, rows, freed });
  };

  const sweepOne = async (ferret: FerretId): Promise<DbResult<number>> => {
    let total = 0;
    for (;;) {
      const held = await deps.db.read<unknown>('SELECT bytes FROM tail_view WHERE ferret = ? LIMIT 1', [ferret]);
      if (!held.ok) return held;
      const parsed = held.value[0] === undefined ? undefined : HeldShape.safeParse(held.value[0]);
      if (parsed === undefined) return ok(total);
      if (!parsed.success) return unreadable('head');
      const excess = parsed.data.bytes - retain;
      if (excess <= 0) return ok(total);
      const cut = await oldest(ferret, excess);
      if (!cut.ok) return cut;
      if (cut.value === undefined) return ok(total);
      const { upTo, rows, freed } = cut.value;
      // The delete must remove exactly the rows counted (`expectChanges`): else nothing changes and the sweep stops with `stale`.
      const done = await deps.db.mutate({
        request: {
          caller: SELF_CALLER,
          requestId: `sweep-${requestDigest([ferret, upTo]).slice(0, 32)}`,
          digest: requestDigest([ferret, upTo, rows, freed]),
          result: JSON.stringify({ rows, freed }),
        },
        statements: [
          { sql: 'DELETE FROM tail_log WHERE ferret = ? AND g <= ?', params: [ferret, upTo], expectChanges: rows },
          { sql: 'UPDATE tail_view SET bytes = bytes - ? WHERE ferret = ?', params: [freed, ferret], expectChanges: 1 },
        ],
      });
      if (!done.ok) return done;
      total += freed;
      await deps.clock.sleep(milliseconds(0));
    }
  };

  const guarded = async (ferret: FerretId): Promise<DbResult<number>> => {
    if (sweeping.has(ferret)) return ok(0);
    sweeping.add(ferret);
    try {
      return await sweepOne(ferret);
    } finally {
      sweeping.delete(ferret);
    }
  };

  return {
    sweep: guarded,
    sweepAll: async () => {
      let total = 0;
      let after = '';
      for (;;) {
        const page = await deps.db.page<unknown>(
          'SELECT ferret FROM tail_view WHERE bytes > ? AND ferret > ? ORDER BY ferret LIMIT 50',
          [retain, after],
        );
        if (!page.ok) return page;
        const parsed = z.array(FerretShape).safeParse(page.value);
        if (!parsed.success) return unreadable('head');
        for (const { ferret } of parsed.data) {
          const freed = await guarded(ferret as FerretId);
          if (!freed.ok) return freed;
          total += freed.value;
        }
        const last = parsed.data.at(-1);
        if (last === undefined || parsed.data.length < 50) return ok(total);
        after = last.ferret;
      }
    },
  };
}
