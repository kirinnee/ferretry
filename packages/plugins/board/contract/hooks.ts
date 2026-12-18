import { defineEvent, defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { LaneIdSchema } from './lanes.ts';
import { CardIdSchema } from './refs.ts';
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
