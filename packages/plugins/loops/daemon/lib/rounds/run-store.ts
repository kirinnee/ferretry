/**
 * The round runner's own rows (`round_runs`): which make tasks it is driving, for whom, and how each ended. A task has at most one
 * run; a finished one is read, never edited back to `active` (a lead who wants more rounds starts the task again, which replaces
 * the finished row). A run ENDS only through the ledger's decision (`Ledger.decide`), together with the round's close and what it tells. The words of a round itself are the round store's (`round-store.ts`).
 */
import { SELF_CALLER, type WorkerDb } from '@ferretry/kernel/worker-db';
import { runMoneyLimits, type MoneyRunLimits } from '../../../contract/effective.ts';
import { LEAD_GONE_REASON_LIKE } from '../../../contract/round-run.ts';
import {
  type RoundRunConfig,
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
  readonly reason: string | null;
  readonly config: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly generation: number;
}

const COLUMNS = `task, project, lead, state, reason, config, started_at AS startedAt, ended_at AS endedAt, generation`;
/** The most runs one tick drives: a machine does not run more rounds than this at once (the ceiling is far lower). */
const MAX_ACTIVE = 200;
/** The most tripped runs one pass of the owner's items looks at (a hold is looked at while its run is among the newest ones). */
const MAX_TRIPPED = 200;

const rowOf = (stored: Stored): RoundRunRow => ({
  ...stored,
  config: RoundRunConfigSchema.parse(JSON.parse(stored.config)),
});

export class RunStore {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
  ) {}

  async get(task: string): Promise<RoundRunRow | undefined> {
    const rows = unwrap(await this.db.read<Stored>(`SELECT ${COLUMNS} FROM round_runs WHERE task = ? LIMIT 1`, [task]));
    return rows[0] === undefined ? undefined : rowOf(rows[0]);
  }

  /**
   * The line of a run that does not move ("Stuck since ..." / "Waiting since ..."), set or cleared with `null`. Only a reason that is empty or
   * already such a line is ever replaced: the reason another wait wrote is not touched, and a run that ended keeps what ended it. `true` when
   * the run's reason is now what was asked.
   */
  async setReason(
    run: { readonly task: string; readonly generation: number },
    reason: string | null,
    requestId: string,
  ): Promise<boolean> {
    await this.store.write(
      { caller: SELF_CALLER, requestId, payload: { task: run.task, reason } },
      [
        {
          sql: `UPDATE round_runs SET reason = ? WHERE task = ? AND generation = ? AND state = 'active' AND (reason IS NULL OR reason LIKE 'Stuck since%' OR reason LIKE 'Waiting since%')`,
          params: [reason, run.task, run.generation],
        },
      ],
      { entity: 'round', id: run.task },
    );
    return ((await this.get(run.task))?.reason ?? null) === reason;
  }

  async active(): Promise<readonly RoundRunRow[]> {
    const rows = unwrap(
      await this.db.page<Stored>(
        `SELECT ${COLUMNS} FROM round_runs WHERE state = 'active' ORDER BY started_at LIMIT ?`,
        [MAX_ACTIVE],
      ),
    );
    return rows.map(rowOf);
  }

  /** The runs the breaker stopped, the newest end first (bounded): the stopped loops the owner may still be asked about. */
  async tripped(limit = MAX_TRIPPED): Promise<readonly RoundRunRow[]> {
    const rows = unwrap(
      await this.db.page<Stored>(
        `SELECT ${COLUMNS} FROM round_runs WHERE state = 'tripped' ORDER BY ended_at DESC LIMIT ?`,
        [limit],
      ),
    );
    return rows.map(rowOf);
  }

  /** The runs the runner ended because their lead no longer exists, the newest end first (bounded): the owner is told about each. */
  async leadGone(limit = MAX_TRIPPED): Promise<readonly RoundRunRow[]> {
    const rows = unwrap(
      await this.db.page<Stored>(
        `SELECT ${COLUMNS} FROM round_runs WHERE state = 'stopped' AND reason LIKE ? ORDER BY ended_at DESC LIMIT ?`,
        [LEAD_GONE_REASON_LIKE, limit],
      ),
    );
    return rows.map(rowOf);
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
      readonly specVersion?: number;
      readonly specDigest?: string;
      readonly allowedLimits?: MoneyRunLimits;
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
        // The version belongs to the start's transaction: a crash cannot leave a new generation with an unknown version.
        {
          sql: `INSERT INTO round_money_runs (task, generation, project, started_at, spec_digest, spec_version, allowed_limits)
            SELECT task, generation, project, started_at, ?, ?, ? FROM round_runs WHERE task = ?
            ON CONFLICT (task, generation) DO NOTHING`,
          params: [
            input.specDigest ?? null,
            input.specVersion ?? null,
            input.allowedLimits === undefined ? null : JSON.stringify(runMoneyLimits(input.allowedLimits)),
            input.task,
          ],
        },
      ],
      { entity: 'round', id: input.task },
    );
    return stamped.ok;
  }
}
