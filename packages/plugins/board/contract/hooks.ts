import { defineEvent, defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { WorkLaneIdSchema } from './work-lanes.ts';
import { CardIdSchema } from './refs.ts';
import type { LoopNowSource } from './loop-now.ts';
import { WorkKindSchema } from './work/kinds.ts';
import type { RepairPressed } from './work-result.ts';
import { BoardChangedSchema, CardActorSchema } from './wire.ts';

/** Takers say yes or no to a task moving lanes (decide, 200 ms). The first no wins with its reason. Taken by none yet. */
export const CardMoving = defineHook('task.moving', {
  mode: 'decide',
  input: z.strictObject({ task: CardIdSchema, from: WorkLaneIdSchema, to: WorkLaneIdSchema, by: CardActorSchema }),
});

/** Published after the write landed (§7.4); the truth is the owner's state, read through `BoardApi`. */
export const CardMoved = defineEvent(
  'board.task-moved',
  z.strictObject({ task: CardIdSchema, from: WorkLaneIdSchema, to: WorkLaneIdSchema }),
);
export const BoardChanged = defineEvent('board.changed', BoardChangedSchema);
/**
 * Something outside the Board began to work on a task by itself (any plugin may publish it, once its start is stored). The Board brings the
 * task's topic back if it was archived, and knows nothing about who it was; an id it does not hold wakes nothing.
 */
export const TaskWorkStarted = defineEvent(
  'board.task-work-started',
  z.strictObject({ task: z.string().min(1).max(64) }),
);

/**
 * What the Board still asks of whoever runs a task's rounds, for the words about a review (the hook `board.round-roles`; Loops provides it).
 * Who works on a task and what is open on it is asked through `board.course`.
 */
export interface RoundRolesSource {
  /**
   * Whether this machine has NO second runtime to review on, by the round runner's own rule (a reviewer never runs on the builder's).
   * It throws when it cannot say, and the board then takes rounds as possible. Absent: it cannot say.
   */
  oneRuntime?(): Promise<boolean>;
  /** Whether a round was EVER started for the task, a closed one too. It throws when it cannot say. Absent: it cannot say. */
  started?(task: string): Promise<boolean>;
  /** The names of the runtimes that can launch now. It throws when they cannot be read. Absent: it cannot say. */
  runtimes?(): Promise<readonly string[]>;
}

/** Contributed while rounds can run on this machine; read afresh each time. */
export const RoundRoles = defineHook('board.round-roles', { mode: 'contribute', item: z.custom<RoundRolesSource>() });

/**
 * WHAT THE SCHEDULER ASKS OF THE ONE WHO RUNS A TASK'S WORK, when no single ferret does (a make task runs rounds, a watch task a
 * timer): stop it when the task FAILED (its deadline passed). Loops takes the orders; Board never imports Loops, so Board DECLARES this
 * hook (`board.work-dispatch`) and Loops contributes the taker. Nothing the scheduler asks starts rounds: they are the lead's own.
 * (Emergency preemption, which pauses and resumes work, is the follow-up E6p and adds its orders then.)
 */
export const WorkOrderSchema = z.strictObject({
  action: z.literal('stop'),
  task: CardIdSchema,
  project: z.string().min(1),
  as: z.enum(['helper', 'lead']),
  kind: WorkKindSchema,
  key: z.string().min(1),
  why: z.string().min(1),
});
export type WorkOrder = z.infer<typeof WorkOrderSchema>;

/** A taker's answer: it took the order, or it says why it did not (another taker may). Parsed where the board reads it. */
export const WorkOrderAnswerSchema = z.discriminatedUnion('taken', [
  z.strictObject({ taken: z.literal(true) }),
  z.strictObject({ taken: z.literal(false), why: z.string().min(1) }),
]);
export type WorkOrderAnswer = z.infer<typeof WorkOrderAnswerSchema>;

export interface WorkDispatchTaker {
  dispatch(order: WorkOrder): Promise<WorkOrderAnswer>;
  /**
   * How many ferrets this task's work holds or will launch in all (the helper included), when the taker knows: a make task with an active
   * run holds its helper, its builder or fixer and its reviewers, and the plan reserves every one of them (D6) until the run ends.
   * `undefined`: the helper alone.
   */
  startFerrets?(task: string): Promise<number | undefined>;
}

/** The takers of the scheduler's orders for work no single ferret holds: contributed by Loops, read afresh by each dispatch. */
export const WorkDispatch = defineHook('board.work-dispatch', {
  mode: 'contribute',
  item: z.custom<WorkDispatchTaker>(),
});

/**
 * WHERE EACH TASK'S LOOP IS NOW, for the line "now" on a card and the lane Doing while a run goes on (`LoopNowSource`, contract `loop-now.ts`).
 * Loops runs the loops; Board never imports Loops, so Board DECLARES this hook (`board.loop-now`) and Loops contributes the source.
 */
export const LoopNowSources = defineHook('board.loop-now', { mode: 'contribute', item: z.custom<LoopNowSource>() });

/**
 * WHO REPAIRS THE SMALL NOTES of a loop's result. The result item has a second press, "Repair them all"; the Board does not start
 * ferrets for a loop (and never imports Loops), so it DECLARES this hook (`board.result-repair`) and Loops contributes the taker.
 * `repair` starts ONE ferret with every note of the pass made at `at` (ms, the time in the item's own key). A press on a pass that is
 * not the newest comes to 'nothing', and asked again for the same pass it starts nothing new.
 */
export interface ResultRepairTaker {
  repair(task: string, at: number): Promise<RepairPressed>;
}

export const ResultRepair = defineHook('board.result-repair', {
  mode: 'contribute',
  item: z.custom<ResultRepairTaker>(),
});
