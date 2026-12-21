import { z } from 'zod';

export const MoveRetrySchema = z.object({
  key: z.string(),
  after: z.number(),
  /** The login a move just failed onto: an owner's Yes to ANOTHER login does not wait out this pause. */
  to: z.string().optional(),
});
/** The logins a move off `key`'s login failed onto in this episode, the oldest failure first. */
export const FailedMovesSchema = z.object({
  key: z.string(),
  to: z.array(z.string()),
  count: z.number(),
  /** The owner was told that no login is left to try: said once an episode. */
  told: z.literal(true).optional(),
});
export const LaunchReadHoldSchema = z.object({
  key: z.string(),
  looks: z.number(),
  since: z.number(),
  told: z.boolean(),
});
