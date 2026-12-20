import { z } from 'zod';
const Instant = z.iso.datetime({ offset: true });
export const NudgeDeliverySchema = z.enum(['pending', 'delivered', 'not-delivered', 'unknown']);
export type NudgeDelivery = z.infer<typeof NudgeDeliverySchema>;
/** One episode and one mailbox id per attempt. Unknown attempts are never repeated. */
export const LadderNudgeSchema = z.object({
  at: Instant,
  lastAt: Instant.optional(),
  launch: z.string().min(1),
  tries: z.number().int().nonnegative(),
  phase: z.enum(['intended', 'sent', 'failed']),
  sendId: z.string().min(1),
  delivery: NudgeDeliverySchema.optional(),
  message: z.string().optional(),
  delivered: z.boolean().optional(),
  provenAt: Instant.optional(),
  cause: z.literal('loop').optional(),
  leadOwed: z.boolean().optional(),
  closed: z.boolean().optional(),
  told: z.boolean().optional(),
});
export type LadderNudge = z.infer<typeof LadderNudgeSchema>;
export const LadderRetrySchema = z.object({ count: z.number().int().positive(), lastAtMs: z.number().finite() });
export const LadderRestartCountsSchema = z.record(z.string(), z.array(Instant).readonly());
/** Recovery intent is critical state: malformed rows stop the reader, never become an empty budget. */
export const InterruptEpisodeSchema = z.object({
  at: Instant,
  launch: z.string().min(1).optional(),
  phase: z.enum(['intended', 'pressed', 'restart-requested', 'stop-requested', 'stopped']).optional(),
  episode: Instant.optional(),
  lastActAt: Instant.optional(),
  restartAt: Instant.optional(),
  pressedAt: Instant.optional(),
  messaged: z.enum(['delivered', 'undelivered', 'owed']).optional(),
  messageSendId: z.string().min(1).optional(),
  message: z.string().optional(),
  attempts: z.number().int().nonnegative().optional(),
  stopAttempts: z.number().int().nonnegative().optional(),
  stopResult: z.string().optional(),
  told: z.boolean().optional(),
  closed: z.boolean().optional(),
  cause: z.literal('loop').optional(),
  source: z.literal('report').optional(),
  leadOwed: z.enum(['stopped', 'kept', 'unconfirmed', 'words', 'restart-unknown', 'restart-stopped']).optional(),
});
export type InterruptEpisode = z.infer<typeof InterruptEpisodeSchema>;
export const InterruptedRowsSchema = z.record(z.string(), InterruptEpisodeSchema);
