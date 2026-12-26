import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * How long an owner's Yes to a move waits for the ferret's background jobs to end, counted FROM THE CLICK. It is fixed: the Warden's own
 * patience (`autoMove.waitMinutes`) is for the moves it makes alone, never for a move the owner has said Yes to.
 */
export const APPROVED_WAIT_MINUTES = 60;

/** One owner's Yes that waits for the jobs of a ferret to end: what the move is, and which step it has reached. */
const ApprovedWaitSchema = z.strictObject({
  /** When the owner pressed Yes (epoch ms): the 60 minutes count from here. */
  at: z.number().int().nonnegative(),
  /** The approval that was answered: it is closed once the Yes has been taken, so the move is checked against THIS one. */
  askId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  trigger: z.enum(['rate_limited', 'budget_exceeded', 'login_ended', 'verdict']),
  /** The proposal's own episode, whole (the key of the approval names it). */
  episode: z.string().min(1),
  /** The trigger's own sentence, for the note the ferret is handed when it moves. */
  because: z.string().min(1).max(512),
  /** The Yes was given for a ferret NEAR its limit (it stood at a quiet prompt), not at it. */
  near: z.boolean().optional(),
  /** When the window the Yes was given for resets (epoch ms), if it was known: a limit is over for certain after it. */
  resetsAt: z.number().int().nonnegative().optional(),
  /** Since when the ferret has worked on without its limit coming back (epoch ms): five minutes of it end a Yes for a ferret AT its limit. */
  workedSince: z.number().int().nonnegative().optional(),
  /** Set just before the move is made and never repeated blind: found after a crash, it is looked at, not made again. */
  making: z.number().int().nonnegative().optional(),
});
export type ApprovedWait = z.infer<typeof ApprovedWaitSchema>;

/** A Yes that ran out without a move: the next question about the same episode is a NEW one (a closed one is never asked again). */
const WaitRanOutSchema = z.strictObject({
  /** The episode the Yes was given for, without the counter. */
  episode: z.string().min(1),
  /** When it ran out (epoch ms): the next question says so for a day, then forgets it. */
  at: z.number().int().nonnegative(),
  /** How many Yes of this episode ran out: the question's key carries it. */
  count: z.number().int().positive(),
  /** The Yes ended because its limit was over (not because 60 minutes ran out): a question that follows it does not say "ran out". */
  over: z.literal(true).optional(),
  /** The jobs that were still running, in the words the owner reads. */
  jobs: z.string().max(240).optional(),
});

const ApprovedWaitsFileSchema = z.strictObject({
  format: z.literal(1),
  /** By ferret id. */
  waits: z.record(z.string(), ApprovedWaitSchema),
  /** By ferret id. */
  ranOut: z.record(z.string(), WaitRanOutSchema),
});
export type ApprovedWaitsFile = z.infer<typeof ApprovedWaitsFileSchema>;

/**
 * `state/warden/approved-waits.json`: the owner's Yes that waits for background jobs, written BEFORE the Yes is answered. Its own small
 * file: nothing in the Warden's move ledger changes, so a build that does not know it never meets a key it would refuse.
 */
export const WARDEN_APPROVED_WAITS = defineState({
  name: 'approved-waits',
  path: 'approved-waits.json',
  store: 'json',
  format: 1,
  maxBytes: 64 * 1024,
  onDamaged: {
    narrower: 'a Yes that still waits for its jobs is not carried out; the owner moves the ferret by hand',
  },
  schema: ApprovedWaitsFileSchema,
});
