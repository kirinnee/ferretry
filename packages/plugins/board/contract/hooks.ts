import { defineEvent, defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { WorkLaneIdSchema } from './work-lanes.ts';
import { CardIdSchema } from './refs.ts';
import { WorkKindSchema } from './work/kinds.ts';
import { BoardChangedSchema, CardActorSchema } from './wire.ts';
import type { RoundMoneyAllowance } from './rounds-stops.ts';

export interface RoundMoneySource {
  read(project: string, specMarkdown: string): RoundMoneyAllowance | undefined;
}
export const ROUND_MONEY_KEY = 'loops';
/** Loops owns the effective settings; Board owns the spec approval and its sentence. */
export const RoundMoney = defineHook('board.round-money', {
  mode: 'provide',
  key: z.literal(ROUND_MONEY_KEY),
  value: z.custom<RoundMoneySource>(),
  takers: ['loops'],
});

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

/** One live ferret of a task's rounds (the builder, a reviewer, the fixer): the task, the ferret and the project it works in. */
export const RoundRoleSchema = z.strictObject({
  task: CardIdSchema,
  ferret: z.string().min(1),
  project: z.string().min(1),
  /**
   * `false` when the ferret belongs to a round that has CLOSED (a reviewer still winding down): it still holds its place, but it no longer fills the
   * run's reservation for the places its NEXT round will launch. Absent: its round is the open one.
   */
  open: z.boolean().optional(),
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
/** What Board DECLARES for a make task's rounds, and Loops contributes: its live ferrets, the scheduler's orders and the money its plan may allow. */
export const ROUND_OFFERS = [{ hook: RoundRoles }, { hook: WorkDispatch }, { hook: RoundMoney }] as const;
