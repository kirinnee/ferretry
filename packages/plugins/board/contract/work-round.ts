/**
 * THE END OF A ROUND RUN, TOLD TO THE BOARD (Work wiring, the round outcome). The loops daemon's runner judges rounds; when the
 * judge ends a run it tells the board ONE of two facts, and the BOARD decides what that does to the task (the runner never writes a
 * stage itself):
 *
 * - a judged PASS: the task goes `work → built` through the same stage rules as any move (its waits, its deadline, its spec). The
 *   pass names the approved spec VERSION the run was judged against; the write refuses a pass for a version that is not the one the
 *   task holds, so a spec replaced while the verdicts were in is never built on the old words.
 * - a BREAKER trip: the task goes `work → stalled` with an OWNER HOLD ({@link WorkOwnerHold}) that only the owner's disposition
 *   clears. A free scheduler slot does not resume it and a new round start does not release it. A trip for the deadline is the
 *   Board's own deadline sweep's to write (`failed`), so that trip is answered, never written here.
 */
import { z } from 'zod';
import { BoardInstantSchema, TASK_ID_BODY } from './refs.ts';
import { CardStageSchema } from './work/phases.ts';

/** A commit as git names it: lower-case hex, SHA-1 or SHA-256. */
const ShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, 'a full lower-case commit id');

/** The judge's pass: the commit it passed and the approved spec version the run was judged against. */
export const RoundPassSchema = z.strictObject({
  sha: ShaSchema,
  specVersion: z.number().int().positive(),
});
export type RoundPass = z.infer<typeof RoundPassSchema>;

/** The words an owner hold and a trip carry are one short sentence: bounded, so a hold can never carry a document. */
const HoldWordsSchema = z.string().trim().min(1).max(500);

/** The durable trip identity: generation and round increase for a task, so older deliveries cannot reapply a hold. */
export const RoundTripKeySchema = z
  .string()
  .max(200)
  .regex(new RegExp(`^loops\\.trip:${TASK_ID_BODY}:g[1-9][0-9]*:(?:0|[1-9][0-9]*)$`, 'u'));

/** A breaker trip: where it stops the task, in words, and the key of the one Inbox question that asks the owner. */
export const RoundTripSchema = z.strictObject({
  stage: z.enum(['stalled', 'failed']),
  words: HoldWordsSchema,
  /** The key of the owner's question (`loops.trip:<task>:g<generation>:<round>`): the disposition is that question's answer. */
  ask: RoundTripKeySchema,
});
export type RoundTrip = z.infer<typeof RoundTripSchema>;

/**
 * What keeps a stalled task stalled: the rounds stopped it, and only the owner's disposition (an answer to `ask`, or the owner's own
 * move) lets it go back to work. It is a recorded fact of the task, never derived: a scheduler slot that frees up is not a disposition.
 */
export const WorkOwnerHoldSchema = z.strictObject({
  by: z.literal('rounds'),
  ask: z.string().min(1).max(200),
  since: BoardInstantSchema,
  words: HoldWordsSchema,
});
export type WorkOwnerHold = z.infer<typeof WorkOwnerHoldSchema>;

/** How many recent keys a task keeps; the newest also rejects EVERY older generation/round, including evicted keys. */
export const TRIPS_KEPT = 16;

/** What a round outcome did: the task moved, or it was already there (the move is idempotent by the task's own stage). */
export const RoundMovedSchema = z.strictObject({
  outcome: z.enum(['moved', 'already']),
  stage: CardStageSchema,
});
export type RoundMoved = z.infer<typeof RoundMovedSchema>;
