/**
 * What a plan writes onto a task (Work wiring E5): `stalled` (waiting for a slot or money), `failed` (the deadline
 * passed) and the way back out of `stalled`. Pure: each function takes a stored task and the instant and returns the task to
 * store, or `null` when it already stands as the plan says.
 *
 * WHY every one goes through `moveTo` and `phaseContextOf` (part A): the move table is the one owner of which stage may
 * follow which, so the scheduler cannot invent a lifecycle. The context is derived from the task's own triage record and
 * discovery facts, never built by hand (A1, A3). A task with no triage record has no context to derive, so it is left alone
 * and the caller says so: it is not a task the scheduler can move.
 *
 * WHY idempotent: the plan runs every 30 seconds. A task already `stalled` is not written again (its reason is a note
 * written when it began to wait, not on every tick), and one already `failed` never moves (a failed task is for a person).
 *
 * `failed` is written ONLY here (A7): the stage route refuses it, so a deadline is judged by one reader of the clock. It is the
 * one write nobody can take back, so it reads ONLY the task's own row: the deadline, the stage and the clock. No roster, lane set,
 * dependency or spend is an input to it (a deadline overrides every wait); they may only colour the reason's words.
 */
import { InstantSchema } from '@ferretry/std';
import {
  CardPhaseSchema,
  type CardStage,
  type Task,
  type TaskActor,
  type WorkBlock,
  moveTo,
  phaseContextOf,
} from '../../../contract/index.ts';
import { withEvent } from '../board/task-actions.ts';
import { isPastDeadline } from './scheduler.ts';
import type { WorkTask } from './to-scheduler.ts';

/** What a stage write stores and why it says so. `null`: the task already stands there. */
export type PlanWrite =
  | { readonly kind: 'write'; readonly task: Task }
  | { readonly kind: 'same' }
  | { readonly kind: 'refused'; readonly why: string };

/** The one actor of a plan's writes. */
export const SCHEDULER_ACTOR: TaskActor = { kind: 'daemon' };

/**
 * The stage a move goes to, or the refusal in words. The context is the one `phaseContextOf` derives from the stored triage
 * record and what discovery recorded: `splits` and `hasProvenCheck` are read only by moves to plans, built and proven, which no
 * plan makes, so they are not guessed from a spec text this task row does not hold.
 */
const moved = (
  work: WorkBlock,
  to: CardStage,
): { readonly ok: true } | { readonly ok: false; readonly why: string } => {
  if (work.triage === undefined) return { ok: false, why: 'it has no triage record to read its moves from' };
  const context = phaseContextOf(work.triage, {
    splits: false,
    hasProvenCheck: false,
    resumeTo: work.resumeTo ?? null,
    assumptions: work.discovery?.assumptions ?? [],
    discoveryOutcome: work.discovery?.outcome ?? null,
  });
  const move = moveTo(work.stage, to, context);
  return move.ok ? { ok: true } : { ok: false, why: move.error.reason };
};

const written = (task: WorkTask, work: WorkBlock, note: string, now: string): PlanWrite => ({
  kind: 'write',
  task: withEvent({ ...task, work }, { type: 'note', text: note }, { now, actor: SCHEDULER_ACTOR }),
});

const without = ({ resumeTo: _resumeTo, ...rest }: WorkBlock): WorkBlock => rest;

/** A ready task that did not fit waits: stage `stalled`, returning to the stage it left. */
export const stallWrite = (task: WorkTask, why: string, now: string): PlanWrite => {
  const work = task.work;
  if (work.stage === 'stalled') return { kind: 'same' };
  const move = moved(work, 'stalled');
  if (!move.ok) return { kind: 'refused', why: move.why };
  // `moveTo` allowed it, so the stage is one of the phases a task waits from.
  const from = CardPhaseSchema.parse(work.stage);
  return written(task, { ...work, stage: 'stalled', resumeTo: from }, `waiting for a slot: ${why}`, now);
};

/** What a failed task was waiting on when its plan was read, in words, and the instant that picture is from: colour for the reason, never an input to the fail. */
export interface WaitedOn {
  readonly what: readonly string[];
  readonly asOf: string;
}

/** Whether a deadline is judged on this task's own row: it is not dropped and stands at `work`, or `stalled` on its way back to it. */
const judged = (task: WorkTask): boolean =>
  task.dropped === null &&
  (task.work.stage === 'work' || (task.work.stage === 'stalled' && task.work.resumeTo === 'work'));

/**
 * The deadline passed: stage `failed`, with the reason and the deadline in the note. Decided on the row as it is NOW and on
 * nothing else: a task whose deadline is absent or still ahead of `now`, or one that is not at `work` (finished, built, dropped,
 * another phase's), is never failed. A deadline overrides every wait, so what the task waited on only colours the note.
 */
export const failWrite = (task: WorkTask, now: string, waited?: WaitedOn): PlanWrite => {
  const work = task.work;
  if (work.stage === 'failed' || !judged(task)) return { kind: 'same' };
  const move = moved(work, 'failed');
  if (!move.ok) return { kind: 'refused', why: move.why };
  const due = work.deadline === undefined ? null : InstantSchema.parse(work.deadline);
  if (!isPastDeadline(due, InstantSchema.parse(now))) return { kind: 'same' };
  const deadline = work.deadline === undefined ? '' : ` (it was due ${work.deadline})`;
  const wait =
    waited === undefined || waited.what.length === 0
      ? ''
      : `; it was waiting on ${waited.what.join(', ')} (as of ${waited.asOf})`;
  return written(task, { ...without(work), stage: 'failed' }, `failed: deadline passed${deadline}${wait}`, now);
};

/** A stalled task that now fits, or no longer waits for a slot, goes back to the stage it left. */
export const resumeWrite = (task: WorkTask, now: string): PlanWrite => {
  const work = task.work;
  if (work.stage !== 'stalled' || work.resumeTo === undefined) return { kind: 'same' };
  const move = moved(work, work.resumeTo);
  if (!move.ok) return { kind: 'refused', why: move.why };
  return written(task, { ...without(work), stage: work.resumeTo }, `a slot is free: back to ${work.resumeTo}`, now);
};
