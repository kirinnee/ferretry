/**
 * THE DESIGN REVIEW OF THE LOOP BEFORE THIS ONE, for reading: after its third round one ferret said "patch" or "redesign", and the task's
 * page still shows what it said. Nothing writes these rows any more; the table stays as it is.
 */
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import type { StepBackChoice } from '../../../contract/index.ts';
import { unwrap } from '../store.ts';

/** What a design review recorded, as stored. */
export interface DesignRecord {
  readonly task: string;
  readonly generation: number;
  /** The round that was judged and then stepped back from. */
  readonly round: number;
  /** The head and visit of that round when the review was started: what the decision is ABOUT. */
  readonly headSha: string;
  readonly visit: number;
  readonly ferret: string | null;
  readonly decision: StepBackChoice | null;
  readonly invariant: string | null;
  readonly why: string | null;
  readonly startedAt: number;
  /** When the reviewer's seat was launched plus the role limit; `null` until it is launched. */
  readonly deadline: number | null;
  readonly answeredAt: number | null;
  /** How many times the runtime REFUSED to start the seat (not counting waits for capacity). */
  readonly launchFailures: number;
}

/** A design review that has answered: the decision every later fixer and reviewer is handed. */
export interface DesignDecision extends DesignRecord {
  readonly decision: StepBackChoice;
  readonly invariant: string;
  readonly why: string;
  readonly ferret: string;
  readonly answeredAt: number;
}

export const isAnswered = (record: DesignRecord | undefined): record is DesignDecision =>
  record !== undefined &&
  record.decision !== null &&
  record.invariant !== null &&
  record.why !== null &&
  record.ferret !== null &&
  record.answeredAt !== null;

const COLUMNS = `task, generation, round, head_sha AS headSha, visit, ferret, decision, invariant, why, started_at AS startedAt,
  deadline, answered_at AS answeredAt, launch_failures AS launchFailures`;

export class DesignStore {
  constructor(private readonly db: WorkerDb) {}

  /** The run generation's design review, if one was started. */
  async of(task: string, generation: number): Promise<DesignRecord | undefined> {
    return unwrap(
      await this.db.read<DesignRecord>(
        `SELECT ${COLUMNS} FROM round_designs WHERE task = ? AND generation = ? LIMIT 1`,
        [task, generation],
      ),
    )[0];
  }

}
