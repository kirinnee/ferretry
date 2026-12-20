import { z } from 'zod';

/** Recovery budgets belong to a ferret, not the daemon's lifetime. An intent already spends a try. */
export const LadderNudgeSchema = z.object({
  at: z.string().datetime(),
  launch: z.string().min(1),
  tries: z.number().int().positive(),
  phase: z.enum(['intended', 'sent', 'failed']),
  cause: z.literal('loop').optional(),
  sendId: z.string().min(1),
  delivered: z.boolean().optional(),
  told: z.boolean().optional(),
});
export type LadderNudge = z.infer<typeof LadderNudgeSchema>;
export const LadderRetrySchema = z.object({ count: z.number().int().positive(), lastAtMs: z.number().finite() });
export const LadderRestartCountsSchema = z.record(z.string(), z.array(z.string().min(1)).readonly());
