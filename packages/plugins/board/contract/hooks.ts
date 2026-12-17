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

/**
 * How many ferrets the rounds of each task run right now (the scheduler counts every ferret, so a make task in a round weighs
 * its builder or fixer and its reviewers). The round runner (Loops) supplies it; Board never imports Loops, so it reads a
 * source it is handed. A source that throws counts as no rounds running: every task then weighs one.
 */
export interface RoundRolesSource {
  /** Live round ferrets by task id: an integer of at least 1 for each task with a round running. */
  liveRoles(): Promise<ReadonlyMap<string, number>>;
}
