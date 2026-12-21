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
  /** The owner was told that no login is left to try (for a login that ended: listed): said once an episode. */
  told: z.literal(true).optional(),
});
export const LaunchReadHoldSchema = z.object({
  key: z.string(),
  looks: z.number(),
  since: z.number(),
  told: z.boolean(),
});
