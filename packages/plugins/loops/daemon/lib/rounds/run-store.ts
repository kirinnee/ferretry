/**
 * The round runner's own rows (`round_runs`): which make tasks it is driving, for whom, and how each ended. A task has at most one
 * run; a finished one is read, never edited back to `active` (a lead who wants more rounds starts the task again, which replaces
 * the finished row). A run ENDS only through the ledger's decision (`Ledger.decide`), together with the round's close and what it tells. The words of a round itself are the round store's (`round-store.ts`).
 */
import { SELF_CALLER, type WorkerDb } from '@ferretry/kernel/worker-db';
import {
  type RoundRunConfig,
  type RoundRunPause,
  RoundRunConfigSchema,
  type RoundRunRow,
  type RoundRunState,
} from '../../../contract/index.ts';
import { type LoopsStore, unwrap } from '../store.ts';

interface Stored {
  readonly task: string;
  readonly project: string;
  readonly lead: string;
  readonly state: RoundRunState;
  readonly pause: RoundRunPause;
  readonly reason: string | null;
  readonly config: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly generation: number;
}

/** A run's pause is its row in `round_run_pauses` at its generation (no row: it goes on). */
const PAUSE = `COALESCE((SELECT p.pause FROM round_run_pauses p WHERE p.task = round_runs.task AND p.generation = round_runs.generation), 'none')`;
const COLUMNS = `task, project, lead, state, ${PAUSE} AS pause, reason, config, started_at AS startedAt, ended_at AS endedAt, generation`;
/** The most runs one tick drives: a machine does not run more rounds than this at once (the ceiling is far lower). */
const MAX_ACTIVE = 200;

const rowOf = (stored: Stored): RoundRunRow => ({
  ...stored,
  config: RoundRunConfigSchema.parse(JSON.parse(stored.config)),
});

export class RunStore {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
    private readonly nowMs: () => number,
  ) {}

  async get(task: string): Promise<RoundRunRow | undefined> {
    const rows = unwrap(await this.db.read<Stored>(`SELECT ${COLUMNS} FROM round_runs WHERE task = ? LIMIT 1`, [task]));
    return rows[0] === undefined ? undefined : rowOf(rows[0]);
  }

  async active(): Promise<readonly RoundRunRow[]> {
    const rows = unwrap(
      await this.db.page<Stored>(
        `SELECT ${COLUMNS} FROM round_runs WHERE state = 'active' AND ${PAUSE} != 'held' ORDER BY started_at LIMIT ?`,
        [MAX_ACTIVE],
      ),
    );
    return rows.map(rowOf);
  }

  /**
   * Asks an active run to pause after the round it is in (idempotent). `false`: the run is not active at that generation.
   * Each call is its own write (a pause after a resume must land again).
   */
  async pauseAfterRound(run: { readonly task: string; readonly generation: number }): Promise<boolean> {
    return await this.writePause(run, 'pause', [
      {
        sql: `INSERT INTO round_run_pauses (task, generation, pause, at)
                SELECT ?, ?, 'after-round', ? WHERE EXISTS (SELECT 1 FROM round_runs WHERE task = ? AND state = 'active' AND generation = ?)
                ON CONFLICT (task, generation) DO NOTHING`,
        params: [run.task, run.generation, this.nowMs(), run.task, run.generation],
        expectChanges: 1,
      },
    ]);
  }

  /** Clears a pause (after-round or held): the round in progress goes on, or the next one opens. `false`: nothing was paused. */
  async resume(run: { readonly task: string; readonly generation: number }): Promise<boolean> {
    return await this.writePause(run, 'resume', [
      {
        sql: 'DELETE FROM round_run_pauses WHERE task = ? AND generation = ?',
        params: [run.task, run.generation],
        expectChanges: 1,
      },
    ]);
  }

  /** One pause write, its own request each time (a pause after a resume must land again). */
  private async writePause(
    run: { readonly task: string; readonly generation: number },
    to: 'pause' | 'resume',
    statements: Parameters<LoopsStore['write']>[1],
  ): Promise<boolean> {
    const stamped = await this.store.write(
      {
        caller: SELF_CALLER,
        requestId: `run-pause:${run.task}:${String(run.generation)}:${to}:${crypto.randomUUID()}`,
        payload: { task: run.task, generation: run.generation, to },
      },
      statements,
      { entity: 'round', id: run.task },
    );
    return stamped.ok;
  }

  /**
   * Starts a run, or restarts a FINISHED one. An active run is left alone (the statement matches nothing and `started` is
   * false), so two starts of one task never make two drivers. The same request id answers the first answer.
   */
  async start(
    caller: string,
    requestId: string,
    input: {
      readonly task: string;
      readonly project: string;
      readonly lead: string;
      readonly config: RoundRunConfig;
      readonly at: number;
    },
  ): Promise<boolean> {
    const stamped = await this.store.write(
      { caller, requestId, payload: { task: input.task, lead: input.lead, config: input.config } },
      [
        {
          sql: `INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at)
                  VALUES (?, ?, ?, 'active', NULL, ?, ?, NULL)
                  ON CONFLICT (task) DO UPDATE SET project = excluded.project, lead = excluded.lead, state = 'active',
                    reason = NULL, config = excluded.config, started_at = excluded.started_at, ended_at = NULL,
                    generation = round_runs.generation + 1
                    WHERE round_runs.state != 'active'`,
          params: [input.task, input.project, input.lead, JSON.stringify(input.config), input.at],
          expectChanges: 1,
        },
        // A restart never resumes what an older generation left open: it is closed in the SAME transaction that starts the new one.
        {
          sql: `UPDATE rounds SET state = 'closed', ended_at = ?, rev = rev + 1 WHERE task = ? AND state != 'closed'`,
          params: [input.at, input.task],
        },
      ],
      { entity: 'round', id: input.task },
    );
    return stamped.ok;
  }
}
