/**
 * The loops store: typed reads and writes over the worker-db handle. Every list read names its LIMIT and an index; every
 * write is one `mutate` (a request stamp, guarded statements). The main thread holds none of it: it posts and decodes.
 *
 * A failure of the database (busy, timeout, damaged) is thrown as `LoopsStoreError`, which the routes answer as a 503.
 */
import {
  type DbFailure,
  type DbResult,
  requestDigest,
  type Statement,
  SELF_CALLER,
  type WorkerDb,
} from '@ferretry/kernel/worker-db';
import type { Result } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import { type LoopId, type LoopState, LoopStateSchema, type RunId } from '../../contract/index.ts';

export class LoopsStoreError extends Error {
  constructor(readonly failure: DbFailure) {
    super(`the loops database could not answer (${failure.kind})`);
    this.name = 'LoopsStoreError';
  }
}

export interface LoopRecord {
  readonly seq: number;
  readonly id: LoopId;
  readonly slug: string;
  readonly project: string;
  readonly state: LoopState;
  readonly nextAt: number | null;
  readonly failClass: string | null;
  readonly failStreak: number;
  readonly configEtag: string | null;
  /** A ferret id, or `owner`. */
  readonly creator: string;
}

export interface HaltRecord {
  readonly at: number;
  readonly by: string;
}

/** A run as stored (`runs` columns, aliased) to the contract's row. */
export interface StoredRun {
  readonly runId: string;
  readonly loopId: string;
  readonly triggerKey: string;
  readonly round: number;
  readonly attempt: number;
  readonly sourceEvent: string | null;
  readonly state: string;
  readonly ferret: string | null;
  readonly startedAt: number | null;
  readonly deadlineAt: number | null;
  readonly endedAt: number | null;
  readonly outcome: string | null;
  readonly reasonClass: string | null;
  readonly usd: number | null;
  readonly report: string | null;
}

/** One loop's numbers for the list (`LoopsStore.summaries`): the day's runs and spend, and how the last run ended. */
export interface StoredSummary {
  readonly runsToday: number;
  readonly usdToday: number | null;
  readonly last: {
    readonly state: string;
    readonly outcome: string | null;
    readonly reasonClass: string | null;
    readonly endedAt: number | null;
  } | null;
}

/** Why a guarded write did not change what it was told to: the row is gone or is not in the state the verb needs. */
export type WriteRefusal = 'stale' | 'exists';

const LOOP_COLUMNS = `id, seq, slug, project, state, next_at AS nextAt, fail_class AS failClass,
  fail_streak AS failStreak, config_etag AS configEtag, creator`;

const unwrap = <T>(result: DbResult<T>): T => {
  if (!result.ok) throw new LoopsStoreError(result.error);
  return result.value;
};

const asRecord = (row: unknown): LoopRecord => {
  const loop = row as LoopRecord;
  return { ...loop, state: LoopStateSchema.parse(loop.state) };
};

/**
 * What a write puts in the change feed: a loop is named by its SLUG (the one key every write knows, even a creation), a run
 * by its run id.
 */
export interface ChangeKey {
  readonly entity: 'loop' | 'run';
  readonly id: string;
}

/** The identity a write is stamped with: who asked, the request they minted, and a digest of what they asked for. */
export interface WriteStamp {
  readonly caller: string;
  readonly requestId: string;
  readonly payload: unknown;
}

export class LoopsStore {
  constructor(private readonly db: WorkerDb) {}

  async page(project: string | undefined, afterSeq: number, limit: number): Promise<readonly LoopRecord[]> {
    const rows =
      project === undefined
        ? await this.db.page<LoopRecord>(`SELECT ${LOOP_COLUMNS} FROM loops WHERE seq > ? ORDER BY seq LIMIT ?`, [
            afterSeq,
            limit,
          ])
        : await this.db.page<LoopRecord>(
            `SELECT ${LOOP_COLUMNS} FROM loops WHERE project = ? AND seq > ? ORDER BY seq LIMIT ?`,
            [project, afterSeq, limit],
          );
    return unwrap(rows).map(asRecord);
  }

  async byId(id: string): Promise<LoopRecord | undefined> {
    const rows = unwrap(await this.db.read<LoopRecord>(`SELECT ${LOOP_COLUMNS} FROM loops WHERE id = ? LIMIT 1`, [id]));
    return rows[0] === undefined ? undefined : asRecord(rows[0]);
  }

  async bySlug(slug: string): Promise<LoopRecord | undefined> {
    const rows = unwrap(
      await this.db.read<LoopRecord>(`SELECT ${LOOP_COLUMNS} FROM loops WHERE slug = ? LIMIT 1`, [slug]),
    );
    return rows[0] === undefined ? undefined : asRecord(rows[0]);
  }

  /** Whether `ferret` is the live ferret of a run of this loop: such a ferret may pause or stop ITS loop. */
  async isLiveRunFerret(loop: LoopId, ferret: string): Promise<boolean> {
    const rows = unwrap(
      await this.db.read<{ one: number }>(
        "SELECT 1 AS one FROM runs WHERE ferret = ? AND loop_id = ? AND state IN ('starting','running') LIMIT 1",
        [ferret, loop],
      ),
    );
    return rows.length > 0;
  }

  async halt(): Promise<HaltRecord | undefined> {
    const rows = unwrap(await this.db.read<HaltRecord>('SELECT at, by FROM halt WHERE id = 1 LIMIT 1'));
    return rows[0];
  }

  /** Every reason a scope (`machine` or a project) starts nothing; a handful of rows at most. */
  async blocks(): Promise<ReadonlyMap<string, string>> {
    const rows = unwrap(
      await this.db.page<{ scope: string; reason: string }>('SELECT scope, reason FROM blocks LIMIT 500'),
    );
    return new Map(rows.map(row => [row.scope, row.reason]));
  }

  /**
   * A loop's runs, newest first, WITHOUT their reports (`report` reads `null` here): 100 reports of 4 KiB would not fit the
   * worker's 256 KiB page cap, so a report is read by the point read `run()`. Keyset on `seq` (`runs_loop_seq`), so a page costs the same at run 5 and run 50,000. */
  async runsOf(
    id: LoopId,
    beforeSeq: number,
    limit: number,
  ): Promise<readonly (StoredRun & { readonly seq: number })[]> {
    return unwrap(
      await this.db.page<StoredRun & { readonly seq: number }>(
        `SELECT seq, run_id AS runId, loop_id AS loopId, trigger_key AS triggerKey, round, attempt,
                  source_event AS sourceEvent, state, ferret, started_at AS startedAt, deadline_at AS deadlineAt,
                  ended_at AS endedAt, outcome, reason_class AS reasonClass, usd, NULL AS report
             FROM runs WHERE loop_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
        [id, beforeSeq, limit],
      ),
    );
  }

  /**
   * What a page of the list shows beside each loop, in ONE statement: today's runs and spend since `dayStartMs`, and the last run.
   * Indexed: the day is a range of `runs_loop_started (loop_id, started_at)`, the last run is one probe of `runs_loop_seq (loop_id, seq)`,
   * per loop of the page (at most `MAX_LIST`), so the cost is the page's, never the table's. `usdToday` is `null` when no run of
   * the day reported a cost.
   */
  async summaries(ids: readonly LoopId[], dayStartMs: number): Promise<ReadonlyMap<string, StoredSummary>> {
    if (ids.length === 0) return new Map();
    const rows = unwrap(
      await this.db.page<{
        readonly loopId: string;
        readonly runsToday: number;
        readonly usdToday: number | null;
        readonly last: string | null;
      }>(
        `WITH ids(id) AS (VALUES ${ids.map(() => '(?)').join(',')})
         SELECT ids.id AS loopId,
           (SELECT COUNT(*) FROM runs r WHERE r.loop_id = ids.id AND r.started_at >= ?) AS runsToday,
           (SELECT SUM(r.usd) FROM runs r WHERE r.loop_id = ids.id AND r.started_at >= ?) AS usdToday,
           (SELECT json_array(r.state, r.outcome, r.reason_class, r.ended_at) FROM runs r
              WHERE r.loop_id = ids.id ORDER BY r.seq DESC LIMIT 1) AS last
         FROM ids LIMIT ?`,
        [...ids, dayStartMs, dayStartMs, ids.length],
      ),
    );
    return new Map(
      rows.map(row => {
        const last =
          row.last === null
            ? null
            : (JSON.parse(row.last) as readonly [string, string | null, string | null, number | null]);
        return [
          row.loopId,
          {
            runsToday: row.runsToday,
            usdToday: row.usdToday,
            last: last === null ? null : { state: last[0], outcome: last[1], reasonClass: last[2], endedAt: last[3] },
          },
        ] as const;
      }),
    );
  }

  async run(runId: string): Promise<StoredRun | undefined> {
    const rows = unwrap(
      await this.db.read<StoredRun>(
        `SELECT run_id AS runId, loop_id AS loopId, trigger_key AS triggerKey, round, attempt,
                  source_event AS sourceEvent, state, ferret, started_at AS startedAt, deadline_at AS deadlineAt,
                  ended_at AS endedAt, outcome, reason_class AS reasonClass, usd, report
             FROM runs WHERE run_id = ? LIMIT 1`,
        [runId],
      ),
    );
    return rows[0];
  }

  /** One transaction for a person's or a ferret's act: replayed with the same request id, the first answer stands. */
  async write(
    stamp: WriteStamp,
    statements: readonly Statement[],
    mark: ChangeKey,
  ): Promise<Result<{ readonly replayed: boolean; readonly rows: readonly (readonly unknown[])[] }, WriteRefusal>> {
    const answer = await this.db.mutate({
      request: {
        caller: stamp.caller,
        requestId: stamp.requestId,
        digest: requestDigest(stamp.payload),
        result: '{"ok":true}',
      },
      statements,
      changes: [{ ...mark, tombstone: false }],
    });
    if (!answer.ok) {
      if (answer.error.kind === 'stale') return err('stale');
      throw new LoopsStoreError(answer.error);
    }
    return ok({
      replayed: answer.value.replayed,
      rows: answer.value.statements.map(each => (each.rows ?? []) as readonly unknown[]),
    });
  }

  /** The store's own write (a config sync, a gate row): deterministic request id, so a replay is a no-op. */
  async writeSelf(
    requestId: string,
    payload: unknown,
    statements: readonly Statement[],
    mark: ChangeKey,
  ): Promise<void> {
    await this.write({ caller: SELF_CALLER, requestId, payload }, statements, mark);
  }

  async report(runId: RunId, ferret: string, outcome: string, text: string, endedAt: number): Promise<boolean> {
    const stamped = await this.write(
      { caller: ferret, requestId: `report:${runId}`, payload: { runId, outcome, text } },
      [
        {
          sql: `UPDATE runs SET outcome = ?, report = ?, ended_at = ?, state = 'done'
                  WHERE run_id = ? AND ferret = ? AND state = 'running' AND outcome IS NULL`,
          params: [outcome, text, endedAt, runId, ferret],
          expectChanges: 1,
        },
      ],
      { entity: 'run', id: runId },
    );
    return stamped.ok;
  }
}
