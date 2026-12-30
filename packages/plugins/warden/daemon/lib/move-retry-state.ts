import { z } from 'zod';

export const MoveRetrySchema = z.object({
  key: z.string(),
  after: z.number(),
  /** The login a move just failed onto: an owner's Yes to ANOTHER login does not wait out this pause. */
  to: z.string().optional(),
});
/** The logins — credential ids ONLY, never wrapper names (the two share a grammar) — a move off `key`'s login failed onto, the oldest first. */
export const FailedMovesSchema = z.object({
  key: z.string(),
  logins: z.array(z.string()),
  count: z.number(),
  /** The limit's reset time once it was known: a key made before it was known (`since:`) stays this episode when it appears. */
  reset: z.number().optional(),
});
/** Since when the move of `key`'s limit is refused because a turn of the ferret runs, and when it was last. */
export const AtWorkSchema = z.object({ key: z.string(), since: z.number(), last: z.number() });
export const LaunchReadHoldSchema = z.object({
  key: z.string(),
  looks: z.number(),
  since: z.number(),
  told: z.boolean(),
});
