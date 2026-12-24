/**
 * A LOOP'S RUN AS A TASK. A loop holds one LASTING task, whose approved spec is its plan. Each run gets a task of its own under it,
 * made by the Board from the text the Board holds: Loops hands over NAMES only (which task, which loop, which run), never a
 * text, a yes, a lead or a number.
 */
import { z } from 'zod';
import { BoardInstantSchema, CardIdSchema } from './refs.ts';
import { LOOP_ID } from './work/repeats.ts';

const LoopIdSchema = z.string().regex(LOOP_ID, 'a loop id such as L12');
const LoopRunIdSchema = z
  .string()
  .max(40)
  .regex(/^L[1-9][0-9]*:r[1-9][0-9]*$/u, 'a run id such as L12:r7');

export const LoopRunRequestSchema = z
  .strictObject({ card: CardIdSchema, loop: LoopIdSchema, run: LoopRunIdSchema })
  .refine(asked => asked.run.startsWith(`${asked.loop}:`), {
    message: 'the run is not one of that loop',
    path: ['run'],
  });
export type LoopRunRequest = z.infer<typeof LoopRunRequestSchema>;

/** Stored on a run's task, once, at birth: whose run it is and which version of the plan it was made from. */
export const WorkLoopRunSchema = z.strictObject({
  loop: LoopIdSchema,
  run: LoopRunIdSchema,
  card: CardIdSchema,
  version: z.number().int().positive(),
});

/** How many of its newest runs a lasting task keeps: more than any plan may start in a day. */
export const LOOP_RUNS_KEPT = 64;

/**
 * The runs a lasting task made, newest last. Kept on the LASTING task, by the same write that makes the run's task: a run that was
 * dropped, archived or moved elsewhere still counts for its day.
 */
export const WorkLoopRunsSchema = z
  .array(z.strictObject({ run: LoopRunIdSchema, task: CardIdSchema, at: BoardInstantSchema }))
  .max(LOOP_RUNS_KEPT);

/** The task a run got, who leads it, and whether it still waits for the owner's own yes. */
export const LoopRunTaskSchema = z.strictObject({
  task: CardIdSchema,
  version: z.number().int().positive(),
  lead: z.string().min(1),
  waitsForYes: z.boolean(),
});
export type LoopRunTask = z.infer<typeof LoopRunTaskSchema>;
