/**
 * The round runner's own rows (`round_runs`): which make tasks it is driving, for whom, and how each ended. A task has at most one
 * run; a finished one is read, never edited back to `active` (a lead who wants more rounds starts the task again, which replaces
 * the finished row). A run ENDS only through the ledger's decision (`Ledger.decide`), together with the round's close and what it tells. The words of a round itself are the round store's (`round-store.ts`).
 */
import { SELF_CALLER, type WorkerDb } from '@ferretry/kernel/worker-db';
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
/** The most ended runs one look at "where are the loops" names. */
const MAX_ENDED = 200;

const rowOf = (stored: Stored): RoundRunRow => ({
  ...stored,
  config: RoundRunConfigSchema.parse(JSON.parse(stored.config)),
});

/** A run this program cannot read: a newer one wrote it, before somebody went back to this one. */
type UnreadRun = Pick<Stored, 'task' | 'generation'>;

export class RunStore {
  /** Which unread runs were told already: the runner looks every few seconds. */
  private readonly told = new Set<string>();

  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
    private readonly unread: (run: UnreadRun) => void = () => {},
  ) {}

  /** The rows this program can read. One it cannot read stands alone, as it is: it never stops the other runs. */
  private readable(rows: readonly Stored[]): readonly RoundRunRow[] {
    return rows.flatMap(stored => {
      try {
        return [rowOf(stored)];
      } catch {
        const key = `${stored.task}:${String(stored.generation)}`;
        if (!this.told.has(key)) this.unread({ task: stored.task, generation: stored.generation });
        this.told.add(key);
        return [];
      }
    });
  }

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
    return this.readable(rows);
  }

  /** Who leads a run that is still active, an unread one included: nobody of them is stopped as the leftover of an ended run. */
  async activeLeads(): Promise<readonly Pick<RoundRunRow, 'lead'>[]> {
    return unwrap(
      await this.db.page<Pick<RoundRunRow, 'lead'>>(
        "SELECT lead FROM round_runs WHERE state = 'active' ORDER BY started_at LIMIT ?",
        [MAX_ACTIVE],
      ),
    );
  }

  /** The runs that ended at `since` or later, whatever ended them, the newest end first (bounded): what the Board's cards still say of them. */
  async endedSince(since: number): Promise<readonly RoundRunRow[]> {
    const rows = unwrap(
      await this.db.page<Stored>(
        `SELECT ${COLUMNS} FROM round_runs WHERE state != 'active' AND ended_at >= ? ORDER BY ended_at DESC LIMIT ?`,
        [since, MAX_ENDED],
      ),
    );
    return this.readable(rows);
  }

  /** The runs the breaker stopped, the newest end first (bounded): the stopped loops the owner may still be asked about. */
  async tripped(limit = MAX_TRIPPED): Promise<readonly RoundRunRow[]> {
    const rows = unwrap(
      await this.db.page<Stored>(
        `SELECT ${COLUMNS} FROM round_runs WHERE state = 'tripped' ORDER BY ended_at DESC LIMIT ?`,
        [limit],
      ),
    );
    return this.readable(rows);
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
