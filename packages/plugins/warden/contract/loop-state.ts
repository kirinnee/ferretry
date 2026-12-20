import { z } from 'zod';

/** Detection context only. The shared recovery store owns every action and delivery fact. */
export const LoopEpisodeSchema = z.object({
  at: z.string().datetime(),
  cursor: z.string().min(1),
  turn: z.number().int().nonnegative(),
  turnStartedAt: z.string().datetime(),
  call: z.string(),
  error: z.string(),
  tool: z.string(),
  message: z.string(),
});
export type LoopEpisode = z.infer<typeof LoopEpisodeSchema>;
