/**
 * The round runner's own rows (`round_runs`): which make tasks it is driving, for whom, and how each ended. A task has at most one
 * run; a finished one is read, never edited back to `active` (a lead who wants more rounds starts the task again, which replaces
 * the finished row). The words of a round itself are the round store's (`round-store.ts`).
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

  async active(): Promise<readonly RoundRunRow[]> {
    const rows = unwrap(
      await this.db.page<Stored>(
        `SELECT ${COLUMNS} FROM round_runs WHERE state = 'active' ORDER BY started_at LIMIT ?`,
        [MAX_ACTIVE],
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
      ],
      { entity: 'round', id: input.task },
    );
    return stamped.ok;
  }

  /**
   * Ends the ACTIVE run of generation `generation` in `state`. A run that already ended keeps its first ending, and a run that
   * was restarted since (a newer generation) is not ended by the old one. The request id carries the generation, so a restart's
   * ending is never a replay of the previous run's.
   */
  async end(
    task: string,
    generation: number,
    state: Exclude<RoundRunState, 'active'>,
    reason: string,
    at: number,
  ): Promise<boolean> {
    const stamped = await this.store.write(
      { caller: SELF_CALLER, requestId: `run-end:${task}:${String(generation)}`, payload: { task, generation } },
      [
        {
          sql: `UPDATE round_runs SET state = ?, reason = ?, ended_at = ? WHERE task = ? AND state = 'active' AND generation = ?`,
          params: [state, reason, at, task, generation],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: task },
    );
    // A replay of this generation's ending is somebody else's ending (a stop racing a pass): not ours.
    return stamped.ok && !stamped.value.replayed;
  }
}
