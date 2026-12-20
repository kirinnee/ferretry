/**
 * THE DESIGN ROWS (step back after round 3): the open-needs snapshot of every CHANGES judgement, and at most one design review per
 * run generation with what its reviewer answered.
 *
 * `round_judged` holds what the judge saw OPEN when it gave a round its CHANGES verdict (issue and file of each need), written in
 * the same transaction that moves the round on. The step-back rule compares two of them.
 *
 * `round_designs` is keyed (task, generation): the PRIMARY KEY is what makes "once per run" true even when a review is missed. The
 * row is written when the review STARTS and carries the head and visit it was started FOR, so a push after the trigger voids it
 * (`drop`): the decision of a review about an old head is never applied and the rule is read again. `deadline` is the ONE time
 * limit, stored when the seat is launched (`Ledger.launched`); an answer is taken only on or before it, and a miss (the reviewer
 * ended without an answer, or the deadline passed) is a guarded write that loses to an answer that landed first. A seat that cannot
 * be started at all is counted (`launch_failures`), apart from a temporary capacity wait, so it reaches the missed-round path.
 */
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import type { DesignRequest, NeedMark, StepBackChoice } from '../../../contract/index.ts';
import type { LoopsStore } from '../store.ts';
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

/** Refusals of the seat's start after which the review is missed: a refused runtime does not wait for the clock forever. */
export const MAX_LAUNCH_FAILURES = 3;

const COLUMNS = `task, generation, round, head_sha AS headSha, visit, ferret, decision, invariant, why, started_at AS startedAt,
  deadline, answered_at AS answeredAt, launch_failures AS launchFailures`;

const RUN_ACTIVE = `EXISTS (SELECT 1 FROM round_runs WHERE task = ? AND state = 'active' AND generation = ?)`;

export class DesignStore {
  constructor(
    private readonly store: LoopsStore,
    private readonly db: WorkerDb,
  ) {}

  /** The run generation's design review, if one was started. */
  async of(task: string, generation: number): Promise<DesignRecord | undefined> {
    return unwrap(
      await this.db.read<DesignRecord>(
        `SELECT ${COLUMNS} FROM round_designs WHERE task = ? AND generation = ? LIMIT 1`,
        [task, generation],
      ),
    )[0];
  }

  /** What the judge saw open at each CHANGES judgement of the generation, oldest first, with the round it was given in. */
  async judged(
    task: string,
    generation: number,
  ): Promise<readonly { readonly round: number; readonly needs: readonly NeedMark[] }[]> {
    const rows = unwrap(
      await this.db.page<{ round: number; needs: string }>(
        'SELECT round, needs FROM round_judged WHERE task = ? AND generation = ? ORDER BY round LIMIT 500',
        [task, generation],
      ),
    );
    return rows.map(row => ({ round: row.round, needs: JSON.parse(row.needs) as NeedMark[] }));
  }

  /**
   * Marks the review as started for `round` on `head` at `visit`, once per run generation: a second start changes nothing. Only
   * while the run is active at its generation.
   */
  async start(
    run: { readonly task: string; readonly generation: number },
    on: { readonly round: number; readonly head: string; readonly visit: number },
    at: number,
  ): Promise<void> {
    await this.store.writeSelf(
      `design-start:${run.task}:${String(run.generation)}:${String(on.round)}:${String(on.visit)}`,
      { task: run.task, generation: run.generation, ...on },
      [
        {
          sql: `INSERT INTO round_designs (task, generation, round, head_sha, visit, started_at)
                  SELECT ?, ?, ?, ?, ?, ? WHERE ${RUN_ACTIVE}
                  ON CONFLICT (task, generation) DO NOTHING`,
          params: [run.task, run.generation, on.round, on.head, on.visit, at, run.task, run.generation],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  /** A push voided the review: its row (answered or not) goes, so the rule reads the new head afresh. */
  async drop(run: { readonly task: string; readonly generation: number }, round: number, visit: number): Promise<void> {
    await this.store.writeSelf(
      `design-drop:${run.task}:${String(run.generation)}:${String(round)}:${String(visit)}`,
      { task: run.task, generation: run.generation, round, visit },
      [
        {
          sql: 'DELETE FROM round_designs WHERE task = ? AND generation = ? AND round = ? AND visit = ?',
          params: [run.task, run.generation, round, visit],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  /** The runtime refused to start the seat: counted apart from a wait for capacity. */
  async launchFailed(run: { readonly task: string; readonly generation: number }): Promise<void> {
    await this.store.writeSelf(
      `design-launch-failed:${run.task}:${String(run.generation)}:${crypto.randomUUID()}`,
      { task: run.task, generation: run.generation },
      [
        {
          sql: 'UPDATE round_designs SET launch_failures = launch_failures + 1 WHERE task = ? AND generation = ?',
          params: [run.task, run.generation],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  /**
   * The design reviewer answers: ONE statement, guarded in its transaction. The round must be `designing` on the head and visit
   * the review was started for, the answer must come on or before the stored deadline, and no answer may be there yet. Answers
   * `true` when this answer is now THE answer.
   */
  async answer(
    stamp: { readonly caller: string; readonly requestId: string },
    input: { readonly task: string; readonly generation: number; readonly round: number; readonly ferret: string },
    answer: DesignRequest,
    at: number,
  ): Promise<boolean> {
    const written = await this.store.write(
      {
        caller: stamp.caller,
        requestId: stamp.requestId,
        payload: { op: 'design', task: input.task, round: input.round, ...answer },
        result: JSON.stringify({ task: input.task, round: input.round }),
      },
      [
        {
          sql: `UPDATE round_designs SET ferret = ?, decision = ?, invariant = ?, why = ?, answered_at = ?
                  WHERE task = ? AND generation = ? AND round = ? AND decision IS NULL AND (deadline IS NULL OR ? <= deadline)
                    AND EXISTS (SELECT 1 FROM rounds r WHERE r.task = round_designs.task AND r.n = round_designs.round
                                  AND r.generation = round_designs.generation AND r.state = 'designing'
                                  AND r.head_sha = round_designs.head_sha AND r.visit = round_designs.visit)`,
          params: [
            input.ferret,
            answer.decision,
            answer.invariant,
            answer.why,
            at,
            input.task,
            input.generation,
            input.round,
            at,
          ],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: input.task },
    );
    return written.ok;
  }
}
