import { defineEvent, defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { LaneIdSchema } from './lanes.ts';
import { CardIdSchema } from './refs.ts';
import { WorkKindSchema } from './work/kinds.ts';
import { BoardChangedSchema, CardActorSchema } from './wire.ts';

/** Takers say yes or no to a task moving lanes (decide, 200 ms). The first no wins with its reason. Taken by none yet. */
export const CardMoving = defineHook('task.moving', {
  mode: 'decide',
  input: z.strictObject({ task: CardIdSchema, from: LaneIdSchema, to: LaneIdSchema, by: CardActorSchema }),
});

/** Published after the write landed (§7.4); the truth is the owner's state, read through `BoardApi`. */
export const CardMoved = defineEvent(
  'board.task-moved',
  z.strictObject({ task: CardIdSchema, from: LaneIdSchema, to: LaneIdSchema }),
);
export const BoardChanged = defineEvent('board.changed', BoardChangedSchema);

/** One live ferret of a task's rounds (the builder, a reviewer, the fixer): the task, the ferret and the project it works in. */
export const RoundRoleSchema = z.strictObject({
  task: CardIdSchema,
  ferret: z.string().min(1),
  project: z.string().min(1),
});
export type RoundRole = z.infer<typeof RoundRoleSchema>;

/**
 * The live ferrets of a task's rounds (the scheduler counts every ferret, so a make task in a round weighs its builder or fixer
 * and its reviewers). The round runner (Loops) knows them; Board never imports Loops, so Board DECLARES this source (the hook
 * `board.round-roles`) and Loops provides it.
 *
 * `roster` is the ONE snapshot of live ferrets the board took for this tick: a source answers only the role ferrets in it, one
 * row each (never a bare count). A source that cannot answer for EVERY role (it fails, or its list may be cut short) must throw:
 * the board then treats capacity as unknown for the tick and plans nothing, never as "no rounds".
 */
export interface RoundRolesSource {
  liveRoles(roster: ReadonlySet<string>): Promise<readonly RoundRole[]>;
}

/** Every live round ferret, by task: contributed by the round runner and read afresh by each planning tick. */
export const RoundRoles = defineHook('board.round-roles', { mode: 'contribute', item: z.custom<RoundRolesSource>() });

/**
 * WHAT THE SCHEDULER ASKS OF THE ONE WHO RUNS A TASK'S WORK, when no single ferret does (a make task runs rounds, a watch task a
 * timer): start it, pause it, or stop it. Loops takes the orders; Board never imports Loops, so Board DECLARES this hook
 * (`board.work-dispatch`) and Loops contributes the taker.
 *
 * `key` names the start (`work:<task>:<starts>`): the same key twice is ONE start, so a taker must be idempotent by it (a
 * dispatch that crashed after its answer replays the same order). `pause` asks the work to stop at the end of its round; it never
 * touches a lead session. `for` is the emergency task a pause makes room for.
 */
export const WorkOrderSchema = z.strictObject({
  action: z.enum(['start', 'pause', 'stop']),
  task: CardIdSchema,
  project: z.string().min(1),
  as: z.enum(['helper', 'lead']),
  kind: WorkKindSchema,
  key: z.string().min(1),
  for: CardIdSchema.optional(),
  why: z.string().min(1),
});
export type WorkOrder = z.infer<typeof WorkOrderSchema>;

/** A taker's answer: it took the order, or it says why it did not (another taker may). Parsed where the board reads it. */
export const WorkOrderAnswerSchema = z.discriminatedUnion('taken', [
  z.strictObject({
    taken: z.literal(true),
    /** A pause was taken but the work still runs until its round ends: the slot is not free yet. Absent: it is free. */
    running: z.boolean().optional(),
  }),
  z.strictObject({
    taken: z.literal(false),
    why: z.string().min(1),
    /** There was nothing for this order to do (a start with no run the scheduler ended): a statement of fact, never a refusal to tell anyone. */
    idle: z.boolean().optional(),
    /**
     * The work was ended by someone's own stop (the lead, the owner, the Warden), not by the scheduler's pause: the scheduler NEVER starts it
     * again, so the board parks the task instead of resuming it. Only a start can be answered so.
     */
    explicit: z.boolean().optional(),
  }),
]);
export type WorkOrderAnswer = z.infer<typeof WorkOrderAnswerSchema>;

export interface WorkDispatchTaker {
  dispatch(order: WorkOrder): Promise<WorkOrderAnswer>;
  /**
   * How many ferrets starting this task's work will run in all (the helper included), when the taker knows: a make task with a kept run
   * starts its helper, its builder or fixer and its reviewers, and the plan counts every one of them (D6). `undefined`: the helper alone.
   */
  startFerrets?(task: string): Promise<number | undefined>;
}

/** The takers of the scheduler's orders for work no single ferret holds: contributed by Loops, read afresh by each dispatch. */
export const WorkDispatch = defineHook('board.work-dispatch', {
  mode: 'contribute',
  item: z.custom<WorkDispatchTaker>(),
});
