/**
 * THE END OF A ROUND RUN, TOLD TO THE BOARD (Work wiring, the round outcome). When the judge passes a run, the Board keeps that somebody else looked at
 * the work: the pass names the approved spec VERSION the run was judged against, and a pass for a version that is not the one the task holds is refused.
 * It moves no task. A run that stopped is nothing the Board is told of: the lead hears both from the loop itself, and says where the task goes.
 */
import { z } from 'zod';
import { BoardInstantSchema, TASK_ID_BODY } from './refs.ts';

/** A commit as git names it: lower-case hex, SHA-1 or SHA-256. */
const ShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, 'a full lower-case commit id');

/** The judge's pass: the commit it passed and the approved spec version the run was judged against. */
export const RoundPassSchema = z.strictObject({
  sha: ShaSchema,
  specVersion: z.number().int().positive(),
});
export type RoundPass = z.infer<typeof RoundPassSchema>;

/** The words of an owner hold: one short sentence. */
const HoldWordsSchema = z.string().trim().min(1).max(500);

/** The key of a stop, as an older build kept it on the task. */
export const RoundTripKeySchema = z
  .string()
  .max(200)
  .regex(new RegExp(`^loops\\.trip:${TASK_ID_BODY}:g[1-9][0-9]*:(?:0|[1-9][0-9]*)$`, 'u'));

/** What an older build wrote on a task whose loop had stopped. Read, so that such a task still opens; it holds nothing, is never written, and goes with the next move. */
export const WorkOwnerHoldSchema = z.strictObject({
  by: z.literal('rounds'),
  ask: z.string().min(1).max(200),
  since: BoardInstantSchema,
  words: HoldWordsSchema,
});

/** The most of them a task has. */
export const TRIPS_KEPT = 16;
