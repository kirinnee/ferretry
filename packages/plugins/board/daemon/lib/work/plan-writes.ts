/** Reversible scheduler writes. Moves that use triage still derive their context from the stored record. */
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
import { pastDeadline } from './deadline.ts';
import { isOpen, keyOf, nextIntentId } from './intent.ts';
import { roundsKeyOf } from './rounds-start.ts';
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

/** What a reversible write says when the task's CURRENT row is past its deadline: the sweep fails it, a plan never moves it. */
const LAPSED = 'its deadline has passed: the deadline sweep fails it, a plan does not move it';

/** The refusal when the row, as it is read at write time, is overdue (Part D's reading of the clock, the one the plan used). */
const overdue = (task: WorkTask, now: string): PlanWrite | undefined =>
  pastDeadline(task, InstantSchema.parse(now)) ? { kind: 'refused', why: LAPSED } : undefined;

/** What a dispatcher intent is written for: the kind, who it concerns and the config digest the decision read. */
export interface IntentSpec {
  readonly kind: 'start' | 'continue' | 'lead';
  readonly ferret?: string;
  readonly config: string;
}

/** The order to start the rounds of one version of a task's plan: the key is the version's own, so the same start is the same run. */
export interface RoundsSpec {
  readonly kind: 'rounds';
  readonly version: number;
  readonly config: string;
}

/** The tries an order that only waited for a time takes along: a wait between them gives no five new ones. */
const triesOf = (last: WorkBlock['intent'], version: number): number =>
  last?.kind === 'rounds' &&
  last.version === version &&
  last.outcome?.kind === 'refused' &&
  last.outcome.code === 'rounds-later'
    ? last.attempt
    : 0;

/**
 * The write of a new intent, from the row as it is read at write time: it needs the task at `work`, not dropped, not past its deadline and
 * holding no OPEN intent (at most one per task: the next id is never a reuse). It stores nothing else, so nothing a person reads changes.
 */
export const intentWrite = (task: WorkTask, spec: IntentSpec | RoundsSpec, now: string): PlanWrite => {
  const { work } = task;
  if (spec.kind === 'rounds' && (work.spec?.version !== spec.version || work.spec.approved?.via !== 'owner'))
    return { kind: 'refused', why: 'its plan changed since the start was decided' };
  if (task.dropped !== null) return { kind: 'refused', why: 'it was dropped' };
  if (work.stage !== 'work') return { kind: 'refused', why: `it is at ${work.stage} now, not at work` };
  if (isOpen(work.intent)) return { kind: 'refused', why: 'it already holds an open intent' };
  const late = overdue(task, now);
  if (late !== undefined) return late;
  const id = nextIntentId(work.intent);
  return {
    kind: 'write',
    task: {
      ...task,
      work: {
        ...work,
        intent: {
          id,
          kind: spec.kind,
          ...(spec.kind === 'rounds'
            ? { key: roundsKeyOf(task.id, spec.version), version: spec.version }
            : {
                key: keyOf(spec.kind, task.id, id),
                ...(spec.ferret === undefined ? {} : { ferret: spec.ferret }),
              }),
          config: spec.config,
          attempt: spec.kind === 'rounds' ? triesOf(work.intent, spec.version) : 0,
        },
      },
    },
  };
};

const without = ({ resumeTo: _resumeTo, ...rest }: WorkBlock): WorkBlock => rest;

/** A ready task that did not fit waits: stage `stalled`, returning to the stage it left. */
export const stallWrite = (task: WorkTask, why: string, now: string): PlanWrite => {
  const work = task.work;
  if (work.stage === 'stalled') return { kind: 'same' };
  const late = overdue(task, now);
  if (late !== undefined) return late;
  const move = moved(work, 'stalled');
  if (!move.ok) return { kind: 'refused', why: move.why };
  // `moveTo` allowed it, so the stage is one of the phases a task waits from.
  const from = CardPhaseSchema.parse(work.stage);
  return written(task, { ...work, stage: 'stalled', resumeTo: from }, `waiting for a slot: ${why}`, now);
};

/** A stalled task that now fits, or no longer waits for a slot, goes back to the stage it left. */
export const resumeWrite = (task: WorkTask, now: string): PlanWrite => {
  const work = task.work;
  if (work.stage !== 'stalled' || work.resumeTo === undefined) return { kind: 'same' };
  const late = overdue(task, now);
  if (late !== undefined) return late;
  const move = moved(work, work.resumeTo);
  if (!move.ok) return { kind: 'refused', why: move.why };
  return written(task, { ...without(work), stage: work.resumeTo }, `a slot is free: back to ${work.resumeTo}`, now);
};

/**
 * A task goes back to its LEAD (a helper that ended on purpose, or failed too often): parked, returning to the stage it left (the
 * move is Part A's, checked by `moveTo`), with NOBODY holding it. Parked is nobody's phase for capacity, so no plan
 * reads it as waiting for a slot and nothing starts on it; the lead moves it back to `work` (and the scheduler then starts a new
 * helper under the next key) or assigns a helper itself. Clearing the assignee is what stops the lead's own move back from handing
 * the task to the ended ferret's rule again at once.
 */
export const handBackWrite = (task: WorkTask, note: string, now: string): PlanWrite => {
  const work = task.work;
  const late = overdue(task, now);
  if (late !== undefined) return late;
  const move = moved(work, 'parked');
  if (!move.ok) return { kind: 'refused', why: move.why };
  // `moveTo` allowed it, so the stage is one of the phases a task is parked from.
  const from = CardPhaseSchema.parse(work.stage);
  return {
    kind: 'write',
    task: withEvent(
      { ...task, assignee: null, work: { ...work, stage: 'parked', resumeTo: from } },
      { type: 'note', text: note },
      { now, actor: SCHEDULER_ACTOR },
    ),
  };
};
