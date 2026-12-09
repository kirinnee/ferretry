/**
 * THE RUNNER'S SQL, over `loops.sqlite` on the worker. Every write is ONE `mutate`: the statements, a change mark and a request
 * stamp, so a crash leaves a whole step or none. A write that must not repeat carries a request id made from what it IS (the run,
 * the key, the round), so a replay answers the stored result and writes nothing; the rest carry `<kind>:<now>:<n>`.
 *
 * Reads are one indexed page or one aggregate each (`runs_live`, `runs_started`, `runs_ended`, `journal_loop`): the runner reads
 * what is alive, what started in the day and what ended in the last day, never a loop's whole history.
 */
import { z } from 'zod';
import { type DbResult, requestDigest, SELF_CALLER, type Statement, type WorkerDb } from '@ferretry/kernel/worker-db';
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import {
  type LoopState,
  LoopStateSchema,
  type ReasonClass,
  ReasonClassSchema,
  type RunOutcome,
  RunOutcomeSchema,
  RunStateSchema,
} from '../../contract/index.ts';
import { LoopsStoreError } from '../lib/store.ts';
import { retryRunId } from './keys.ts';
import type { RunView } from './state.ts';

const PAGE = 400;
const MarkSchema = z.enum(['retried', 'halted']);
const KEEP_JOURNAL = 500;
const KEEP_BOOTS = 200;

const unwrap = <T>(result: DbResult<T>): T => {
  if (!result.ok) throw new LoopsStoreError(result.error);
  return result.value;
};

const RUN_COLUMNS = `seq, run_id AS runId, loop_id AS loopId, project, trigger_key AS triggerKey, round, attempt,
  state, ferret, started_at AS startedAt, deadline_at AS deadlineAt, ended_at AS endedAt, outcome, reason_class AS reasonClass,
  (SELECT level FROM run_notes WHERE run_notes.run_id = runs.run_id AND level IN ('retried','halted')) AS mark`;

/** The row a read returns, made a typed view: the vocabularies are checked, never trusted from a file. */
const asView = (row: RunView): RunView => ({
  ...row,
  state: RunStateSchema.parse(row.state),
  outcome: row.outcome === null ? null : RunOutcomeSchema.parse(row.outcome),
  reasonClass: row.reasonClass === null ? null : ReasonClassSchema.parse(row.reasonClass),
  ferret: row.ferret === null ? null : FerretIdSchema.parse(row.ferret),
  mark: row.mark === null ? null : MarkSchema.parse(row.mark),
});

export interface LoopRecordRow {
  readonly id: string;
  readonly slug: string;
  readonly project: string;
  readonly state: LoopState;
  readonly nextAt: number | null;
}

export interface DayUsage {
  readonly loopId: string;
  readonly project: string;
  readonly runs: number;
  /** Dollars of the runs whose spend is known. */
  readonly usd: number;
  /** Runs with no known spend yet (still running, or Usage did not know). */
  readonly unknown: number;
  /** Runs that started within the last minute. */
  readonly lastMinute: number;
}

/** What to record for a run that is not simply queued. */
export interface Refusal {
  readonly reasonClass: ReasonClass;
  readonly text: string;
}

export interface EnqueueSpec {
  readonly loopId: string;
  readonly project: string;
  readonly triggerKey: string;
  readonly round: number;
  /** `source:eventId` of the event that caused it; unique per loop. */
  readonly sourceEvent?: string;
  readonly skip?: Refusal;
}

export interface Finish {
  readonly state: 'done' | 'failed' | 'stopped';
  readonly outcome: RunOutcome | null;
  readonly reasonClass: ReasonClass | null;
  readonly usd: number | null;
}

/** The runner's own decision about a run, remembered so it is made once (`retried`, `halted`). */
const markStatement = (runId: string, level: 'retried' | 'halted'): Statement => ({
  sql: `INSERT INTO run_notes (run_id, level, text) VALUES (?, ?, ?)
          ON CONFLICT (run_id) DO UPDATE SET level = excluded.level`,
  params: [
    runId,
    level,
    level === 'retried' ? 'a dead worker: tried again, no round spent' : 'the loop halted on this run',
  ],
});

export class RunnerRepo {
  private sequence = 0;

  constructor(
    private readonly db: WorkerDb,
    private readonly nowMs: () => number,
  ) {}

  // ── reads ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async loops(): Promise<readonly LoopRecordRow[]> {
    const out: LoopRecordRow[] = [];
    let after = 0;
    for (;;) {
      const rows = unwrap(
        await this.db.page<LoopRecordRow & { seq: number }>(
          'SELECT seq, id, slug, project, state, next_at AS nextAt FROM loops WHERE seq > ? ORDER BY seq LIMIT ?',
          [after, PAGE],
        ),
      );
      for (const row of rows) out.push({ ...row, state: LoopStateSchema.parse(row.state) });
      if (rows.length < PAGE) return out;
      after = Math.max(...rows.map(row => row.seq));
    }
  }

  /** Every queued, starting and running run, oldest first (`runs_live`). */
  async live(): Promise<readonly RunView[]> {
    const out: RunView[] = [];
    let after = 0;
    for (;;) {
      const rows = unwrap(
        await this.db.page<RunView>(
          `SELECT ${RUN_COLUMNS} FROM runs WHERE state IN ('queued','starting','running') AND seq > ? ORDER BY seq LIMIT ?`,
          [after, PAGE],
        ),
      );
      out.push(...rows.map(asView));
      if (rows.length < PAGE) return out;
      after = Math.max(...rows.map(row => row.seq));
    }
  }

  /** Every run that ENDED at or after `since`, oldest ending first (`runs_ended`): the heads and dead workers are read from it. */
  async endedSince(since: number): Promise<readonly RunView[]> {
    const out: RunView[] = [];
    let at = since;
    let after = 0;
    for (;;) {
      const rows = unwrap(
        await this.db.page<RunView & { readonly cursorAt: number }>(
          `SELECT ${RUN_COLUMNS}, ended_at AS cursorAt FROM runs WHERE ended_at IS NOT NULL AND (ended_at > ? OR (ended_at = ? AND seq > ?))
             ORDER BY ended_at, seq LIMIT ?`,
          [at, at, after, PAGE],
        ),
      );
      out.push(...rows.map(asView));
      if (rows.length < PAGE) return out;
      // The page is ordered by (ended_at, seq): its end is the largest end time and, among those, the largest sequence.
      at = Math.max(...rows.map(row => row.cursorAt));
      after = Math.max(...rows.filter(row => row.cursorAt === at).map(row => row.seq));
    }
  }

  /** What each loop started since `since` (`runs_started`), and how many of those within the last minute. */
  async usage(since: number, minuteAgo: number): Promise<readonly DayUsage[]> {
    return unwrap(
      await this.db.page<DayUsage>(
        `SELECT loop_id AS loopId, project, COUNT(*) AS runs, COALESCE(SUM(usd), 0) AS usd,
                COALESCE(SUM(usd IS NULL), 0) AS unknown, COALESCE(SUM(started_at >= ?), 0) AS lastMinute
           FROM runs WHERE started_at >= ? GROUP BY loop_id, project LIMIT 1000`,
        [minuteAgo, since],
      ),
    );
  }

  /** The reason key of each loop's newest journal row (`null` key: the machine's). */
  async lastReasons(): Promise<ReadonlyMap<string | null, string>> {
    const rows = unwrap(
      await this.db.page<{ loopId: string | null; reasonKey: string }>(
        'SELECT loop_id AS loopId, reason_key AS reasonKey FROM journal WHERE seq IN (SELECT MAX(seq) FROM journal GROUP BY loop_id) LIMIT 1000',
      ),
    );
    return new Map(rows.map(row => [row.loopId, row.reasonKey]));
  }

  async run(runId: string): Promise<RunView | undefined> {
    const rows = unwrap(
      await this.db.read<RunView>(`SELECT ${RUN_COLUMNS} FROM runs WHERE run_id = ? LIMIT 1`, [runId]),
    );
    return rows[0] === undefined ? undefined : asView(rows[0]);
  }

  /** One loop's row, or `undefined`. */
  async loopById(id: string): Promise<LoopRecordRow | undefined> {
    const rows = unwrap(
      await this.db.read<LoopRecordRow>(
        'SELECT id, slug, project, state, next_at AS nextAt FROM loops WHERE id = ? LIMIT 1',
        [id],
      ),
    );
    const [row] = rows;
    return row === undefined ? undefined : { ...row, state: LoopStateSchema.parse(row.state) };
  }

  /** The id of the first-attempt run that holds this key and round. Throws when there is none (the caller just wrote it). */
  async runIdOf(spec: Pick<EnqueueSpec, 'loopId' | 'triggerKey' | 'round'>): Promise<string> {
    const rows = unwrap(
      await this.db.read<{ runId: string }>(
        'SELECT run_id AS runId FROM runs WHERE loop_id = ? AND trigger_key = ? AND round = ? AND attempt = 1 LIMIT 1',
        [spec.loopId, spec.triggerKey, spec.round],
      ),
    );
    const [row] = rows;
    if (row === undefined)
      throw new Error(`no run holds ${spec.loopId} ${spec.triggerKey} round ${String(spec.round)}`);
    return row.runId;
  }

  /** Runs that were picked to start and never confirmed running: a crash left them. The boot re-drives each. */
  async starting(): Promise<readonly RunView[]> {
    return unwrap(
      await this.db.page<RunView>(`SELECT ${RUN_COLUMNS} FROM runs WHERE state = 'starting' ORDER BY seq LIMIT ?`, [
        PAGE,
      ]),
    ).map(asView);
  }

  /** The newest report a trigger key's earlier runs left (a run is told what the last one found). */
  async lastReport(loopId: string, triggerKey: string): Promise<string | null> {
    const rows = unwrap(
      await this.db.read<{ report: string }>(
        'SELECT report FROM runs WHERE loop_id = ? AND trigger_key = ? AND report IS NOT NULL ORDER BY round DESC, attempt DESC LIMIT 1',
        [loopId, triggerKey],
      ),
    );
    return rows[0]?.report ?? null;
  }

  async queuedCount(loopId: string): Promise<number> {
    const rows = unwrap(
      await this.db.read<{ n: number }>("SELECT COUNT(*) AS n FROM runs WHERE loop_id = ? AND state = 'queued'", [
        loopId,
      ]),
    );
    return rows[0]?.n ?? 0;
  }

  async cursor(source: string): Promise<number> {
    const rows = unwrap(
      await this.db.read<{ version: number }>('SELECT version FROM cursors WHERE source = ? LIMIT 1', [source]),
    );
    return rows[0]?.version ?? 0;
  }

  async exists(spec: Pick<EnqueueSpec, 'loopId' | 'triggerKey' | 'round' | 'sourceEvent'>): Promise<boolean> {
    const rows = unwrap(
      await this.db.read<{ one: number }>(
        `SELECT 1 AS one FROM runs WHERE (loop_id = ? AND trigger_key = ? AND round = ? AND attempt = 1)
            OR (loop_id = ? AND source_event = ?) LIMIT 1`,
        [spec.loopId, spec.triggerKey, spec.round, spec.loopId, spec.sourceEvent ?? null],
      ),
    );
    return rows.length > 0;
  }

  /** The newest rows of `boots`, for the breaker. */
  async bootsSince(since: number): Promise<readonly number[]> {
    return unwrap(
      await this.db.page<{ at: number }>('SELECT at FROM boots WHERE at >= ? ORDER BY at LIMIT ?', [since, KEEP_BOOTS]),
    ).map(row => row.at);
  }

  // ── writes ──────────────────────────────────────────────────────────────────────────────────────────────────────

  private async write(
    requestId: string,
    payload: unknown,
    statements: readonly Statement[],
    mark: { readonly entity: 'loop' | 'run'; readonly id: string },
  ): Promise<readonly (readonly unknown[])[] | undefined> {
    const result = await this.db.mutate({
      request: { caller: SELF_CALLER, requestId, digest: requestDigest(payload), result: '{"ok":true}' },
      statements,
      changes: [{ ...mark, tombstone: false }],
    });
    if (!result.ok) {
      if (result.error.kind === 'stale') return undefined;
      throw new LoopsStoreError(result.error);
    }
    return result.value.replayed
      ? undefined
      : result.value.statements.map(each => (each.rows ?? []) as readonly unknown[]);
  }

  /** A write that may be repeated on purpose: its request id is new each time. */
  private fresh(kind: string): string {
    this.sequence += 1;
    return `${kind}:${String(this.nowMs())}:${String(this.sequence)}`;
  }

  /** `INSERT`s of one new run, numbered `L12:r<n>` from the loop's own counter in the same transaction. */
  private enqueueStatements(spec: EnqueueSpec, now: number): readonly Statement[] {
    const skipped = spec.skip !== undefined;
    return [
      {
        sql: 'INSERT INTO run_counters (loop_id, n) VALUES (?, 1) ON CONFLICT (loop_id) DO UPDATE SET n = n + 1',
        params: [spec.loopId],
      },
      {
        sql: `INSERT INTO runs (run_id, loop_id, project, trigger_key, round, attempt, source_event, state, ended_at, reason_class)
                SELECT loop_id || ':r' || n, ?, ?, ?, ?, 1, ?, ?, ?, ? FROM run_counters WHERE loop_id = ?`,
        params: [
          spec.loopId,
          spec.project,
          spec.triggerKey,
          spec.round,
          spec.sourceEvent ?? null,
          skipped ? 'skipped' : 'queued',
          skipped ? now : null,
          spec.skip?.reasonClass ?? null,
          spec.loopId,
        ],
        expectChanges: 1,
      },
      ...(spec.skip === undefined
        ? []
        : [
            {
              sql: `INSERT INTO run_notes (run_id, level, text)
                      SELECT run_id, NULL, ? FROM runs WHERE loop_id = ? AND trigger_key = ? AND round = ? AND attempt = 1`,
              params: [spec.skip.text.slice(0, 300), spec.loopId, spec.triggerKey, spec.round],
            },
          ]),
    ];
  }

  /**
   * A new queued run (or, with `skip`, one recorded as skipped). The key `(loop, trigger_key, round)` and the source event are
   * unique: a key already recorded is NOT written again, so a clock that jumps back or an event that repeats is one run.
   * Answers whether a row was written.
   */
  async enqueue(spec: EnqueueSpec): Promise<boolean> {
    if (await this.exists(spec)) return false;
    const rows = await this.write(
      `enqueue:${spec.loopId}:${spec.triggerKey}:${String(spec.round)}`,
      { loopId: spec.loopId, triggerKey: spec.triggerKey, round: spec.round },
      this.enqueueStatements(spec, this.nowMs()),
      { entity: 'loop', id: spec.loopId },
    );
    return rows !== undefined;
  }

  /**
   * One batch of events from a source: every new run AND the cursor in ONE transaction, so a crash between them neither loses
   * an event nor makes one twice. Answers how many runs were written.
   */
  async ingest(source: string, version: number, specs: readonly EnqueueSpec[]): Promise<number> {
    const fresh: EnqueueSpec[] = [];
    const seen = new Set<string>();
    for (const spec of specs) {
      const identity = `${spec.loopId}\u0000${spec.sourceEvent ?? ''}\u0000${spec.triggerKey}\u0000${String(spec.round)}`;
      if (seen.has(identity) || (await this.exists(spec))) continue;
      seen.add(identity);
      fresh.push(spec);
    }
    const now = this.nowMs();
    await this.write(
      // The request id names the batch by what is IN it, so a source that reports one version twice with other events is not a conflict.
      `ingest:${source}:${String(version)}:${requestDigest(fresh.map(spec => [spec.loopId, spec.triggerKey, spec.round, spec.sourceEvent ?? null]))}`,
      { source, version },
      [
        ...fresh.flatMap(spec => this.enqueueStatements(spec, now)),
        {
          sql: 'INSERT INTO cursors (source, version) VALUES (?, ?) ON CONFLICT (source) DO UPDATE SET version = excluded.version',
          params: [source, version],
        },
      ],
      { entity: 'loop', id: `cursor:${source}` },
    );
    return fresh.length;
  }

  /** A queued run is superseded or refused: it ends `skipped` with its class and the sentence. Answers whether it changed. */
  async skip(runId: string, refusal: Refusal, level: string | null = null): Promise<boolean> {
    const rows = await this.write(
      `skip:${runId}`,
      { runId },
      [
        {
          sql: `UPDATE runs SET state = 'skipped', reason_class = ?, ended_at = ? WHERE run_id = ? AND state = 'queued'`,
          params: [refusal.reasonClass, this.nowMs(), runId],
          expectChanges: 1,
        },
        {
          sql: 'INSERT INTO run_notes (run_id, level, text) VALUES (?, ?, ?) ON CONFLICT (run_id) DO NOTHING',
          params: [runId, level, refusal.text.slice(0, 300)],
        },
      ],
      { entity: 'run', id: runId },
    );
    return rows !== undefined;
  }

  /** `queued → starting`: THE lease of a start. Answers `false` when another pass took it. */
  async claim(runId: string): Promise<boolean> {
    const rows = await this.write(
      `claim:${runId}`,
      { runId },
      [
        {
          sql: `UPDATE runs SET state = 'starting', started_at = ? WHERE run_id = ? AND state = 'queued'`,
          params: [this.nowMs(), runId],
          expectChanges: 1,
        },
      ],
      { entity: 'run', id: runId },
    );
    return rows !== undefined;
  }

  /** The pre-minted ferret and the deadline, written BEFORE the start effect. */
  async markFerret(runId: string, ferret: string, deadlineAt: number): Promise<boolean> {
    const rows = await this.write(
      `ferret:${runId}`,
      { runId, ferret },
      [
        {
          sql: `UPDATE runs SET ferret = ?, deadline_at = COALESCE(deadline_at, ?) WHERE run_id = ? AND state = 'starting'`,
          params: [ferret, deadlineAt, runId],
          expectChanges: 1,
        },
      ],
      { entity: 'run', id: runId },
    );
    return rows !== undefined;
  }

  async markRunning(runId: string): Promise<boolean> {
    const rows = await this.write(
      `running:${runId}`,
      { runId },
      [
        {
          sql: `UPDATE runs SET state = 'running' WHERE run_id = ? AND state = 'starting'`,
          params: [runId],
          expectChanges: 1,
        },
      ],
      { entity: 'run', id: runId },
    );
    return rows !== undefined;
  }

  /** The run ends. Only a run still `starting` or `running` ends: one a report already closed stays as it is. */
  async finish(runId: string, end: Finish): Promise<boolean> {
    const rows = await this.write(
      `finish:${runId}`,
      { runId },
      [
        {
          sql: `UPDATE runs SET state = ?, outcome = COALESCE(outcome, ?), reason_class = ?, usd = ?, ended_at = ?
                  WHERE run_id = ? AND state IN ('starting','running')`,
          params: [end.state, end.outcome, end.reasonClass, end.usd, this.nowMs(), runId],
          expectChanges: 1,
        },
      ],
      { entity: 'run', id: runId },
    );
    return rows !== undefined;
  }

  /** The next attempt of a dead worker's round: same key, same round, `attempt + 1`, and no round is spent. */
  async retry(run: RunView): Promise<boolean> {
    const runId = retryRunId(run.runId);
    if (runId === undefined) return false;
    const rows = await this.write(
      `retry:${runId}`,
      { runId },
      [
        {
          sql: `INSERT INTO runs (run_id, loop_id, project, trigger_key, round, attempt, state)
                  SELECT ?, ?, ?, ?, ?, ?, 'queued'
                   WHERE NOT EXISTS (SELECT 1 FROM runs WHERE run_id = ?)`,
          params: [runId, run.loopId, run.project, run.triggerKey, run.round, run.attempt + 1, runId],
          expectChanges: 1,
        },
        markStatement(run.runId, 'retried'),
      ],
      { entity: 'run', id: runId },
    );
    return rows !== undefined;
  }

  /** The loop halts on a failure class (an `on` loop only: a loop the owner paused stays paused). */
  async halt(loopId: string, runId: string, reasonClass: ReasonClass, streak: number): Promise<boolean> {
    const rows = await this.write(
      this.fresh('halt'),
      { loopId, reasonClass },
      [
        {
          sql: `UPDATE loops SET state = 'halted', fail_class = ?, fail_streak = ? WHERE id = ? AND state = 'on'`,
          params: [reasonClass, streak, loopId],
          expectChanges: 1,
        },
        markStatement(runId, 'halted'),
      ],
      { entity: 'loop', id: loopId },
    );
    return rows !== undefined;
  }

  async arm(loopId: string, nextAt: number | null): Promise<void> {
    await this.write(
      this.fresh('arm'),
      { loopId, nextAt },
      [{ sql: 'UPDATE loops SET next_at = ? WHERE id = ?', params: [nextAt, loopId] }],
      { entity: 'loop', id: loopId },
    );
  }

  /** Writes a journal row (the newest is the loop's refusal memory, §14 rule 6) and keeps the table small. */
  async journal(loopId: string | null, kind: string, reasonKey: string, text: string): Promise<void> {
    await this.write(
      this.fresh('journal'),
      { loopId, kind, reasonKey },
      [
        {
          sql: 'INSERT INTO journal (at, loop_id, kind, reason_key, text) VALUES (?, ?, ?, ?, ?)',
          params: [this.nowMs(), loopId, kind, reasonKey, text.slice(0, 500)],
        },
        { sql: 'DELETE FROM journal WHERE seq <= (SELECT MAX(seq) FROM journal) - ?', params: [KEEP_JOURNAL] },
      ],
      { entity: 'loop', id: loopId ?? 'journal' },
    );
  }

  /** The owner is owed an ask, once for this key however often it is decided. Answers whether it is new. */
  async raise(raiseKey: string, loopId: string | null, text: string): Promise<boolean> {
    const rows = await this.write(
      `raise:${raiseKey}`,
      { raiseKey },
      [
        {
          sql: 'INSERT INTO raises (raise_key, at, loop_id, text) VALUES (?, ?, ?, ?)',
          params: [raiseKey, this.nowMs(), loopId, text.slice(0, 500)],
        },
      ],
      { entity: 'loop', id: `raise:${raiseKey}` },
    );
    return rows !== undefined;
  }

  async boot(): Promise<void> {
    await this.write(
      this.fresh('boot'),
      {},
      [
        { sql: 'INSERT OR REPLACE INTO boots (at, ok) VALUES (?, 1)', params: [this.nowMs()] },
        { sql: 'DELETE FROM boots WHERE at <= (SELECT MAX(at) FROM boots) - 86400000', params: [] },
      ],
      { entity: 'loop', id: 'boot' },
    );
  }
}
