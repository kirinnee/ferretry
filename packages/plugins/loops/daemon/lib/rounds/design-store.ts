/**
 * THE DESIGN ROWS (step back after round 3): at most one design review per run generation, and what its reviewer answered.
 *
 * `round_designs` is keyed (task, generation): the PRIMARY KEY is what makes "once per run" true even when a review is missed and a
 * later round would fire the rule again. A row is written when the review STARTS (the answer columns empty: `fired`) and the
 * answer fills it in later, only from the design-reviewer ferret that was started for it and only while its round is `designing`.
 * The same answer sent twice is one answer; a different one is refused: the first is the decision.
 */
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import type { DesignRequest, StepBackChoice } from '../../../contract/index.ts';
import type { LoopsStore } from '../store.ts';
import { unwrap } from '../store.ts';

/** What a design review recorded, as stored. */
export interface DesignRecord {
  readonly task: string;
  readonly generation: number;
  /** The round that was judged and then stepped back from. */
  readonly round: number;
  readonly ferret: string | null;
  readonly decision: StepBackChoice | null;
  readonly invariant: string | null;
  readonly why: string | null;
  readonly startedAt: number;
}

/** A design review that has answered: the decision every later fixer and reviewer is handed. */
export interface DesignDecision extends DesignRecord {
  readonly decision: StepBackChoice;
  readonly invariant: string;
  readonly why: string;
  readonly ferret: string;
}

export const isAnswered = (record: DesignRecord | undefined): record is DesignDecision =>
  record !== undefined &&
  record.decision !== null &&
  record.invariant !== null &&
  record.why !== null &&
  record.ferret !== null;

const COLUMNS = `task, generation, round, ferret, decision, invariant, why, started_at AS startedAt`;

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

  /**
   * Marks the review as started for `round`, once per run generation: a second start (a replay, or a second firing) changes
   * nothing. Only while the run is active at its generation and the round is still `designing`.
   */
  async start(run: { readonly task: string; readonly generation: number }, round: number, at: number): Promise<void> {
    await this.store.writeSelf(
      `design-start:${run.task}:${String(run.generation)}:${String(round)}`,
      { task: run.task, generation: run.generation, round },
      [
        {
          sql: `INSERT INTO round_designs (task, generation, round, started_at)
                  SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM round_runs WHERE task = ? AND state = 'active' AND generation = ?)
                  ON CONFLICT (task, generation) DO NOTHING`,
          params: [run.task, run.generation, round, at, run.task, run.generation],
        },
      ],
      { entity: 'round', id: run.task },
    );
  }

  /**
   * The design reviewer answers: ONE statement, guarded in its transaction. The round must be `designing`, the ferret must be the
   * one the review's start intent named (the caller checks its role row), and no answer may be there yet. Answers `true` when this
   * answer is now THE answer (this write, or the same words sent before).
   */
  async answer(
    stamp: { readonly caller: string; readonly requestId: string },
    input: { readonly task: string; readonly generation: number; readonly round: number; readonly ferret: string },
    answer: DesignRequest,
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
          sql: `UPDATE round_designs SET ferret = ?, decision = ?, invariant = ?, why = ?
                  WHERE task = ? AND generation = ? AND round = ? AND decision IS NULL
                    AND EXISTS (SELECT 1 FROM rounds WHERE task = ? AND n = ? AND generation = ? AND state = 'designing')`,
          params: [
            input.ferret,
            answer.decision,
            answer.invariant,
            answer.why,
            input.task,
            input.generation,
            input.round,
            input.task,
            input.round,
            input.generation,
          ],
          expectChanges: 1,
        },
      ],
      { entity: 'round', id: input.task },
    );
    return written.ok;
  }
}
