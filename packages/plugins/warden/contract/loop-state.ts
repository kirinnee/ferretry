import { z } from 'zod';

/** One loop's action checkpoint. Its exact call/error are already masked by Conversation. */
export const LoopEpisodeSchema = z.object({
  at: z.string().datetime(),
  cursor: z.string().min(1),
  turn: z.number().int().nonnegative(),
  turnStartedAt: z.string().datetime(),
  provenAt: z.string().datetime().optional(),
  proofSendId: z.string().min(1).optional(),
  afterAt: z.string().datetime(),
  call: z.string(),
  error: z.string(),
  tool: z.string(),
  message: z.string(),
  owed: z.enum(['nudge', 'interrupt', 'unanswered']).optional(),
});
export type LoopEpisode = z.infer<typeof LoopEpisodeSchema>;
