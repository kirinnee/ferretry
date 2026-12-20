import { z } from 'zod';
const Instant = z.iso.datetime({ offset: true });
const NudgeDeliverySchema = z.enum(['pending', 'delivered', 'not-delivered', 'unknown']);
export type NudgeDelivery = z.infer<typeof NudgeDeliverySchema>;
/** One episode and one mailbox id per attempt. Unknown attempts are never repeated. */
export const LadderNudgeSchema = z.object({
  at: Instant,
  lastAt: Instant,
  launch: z.string().min(1),
  tries: z.number().int().nonnegative(),
  phase: z.enum(['intended', 'sent', 'failed']),
  sendId: z.string().min(1),
  delivery: NudgeDeliverySchema,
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
const InterruptEpisodeSchema = z
  .object({
    at: Instant,
    launch: z.string().min(1),
    phase: z.enum(['intended', 'pressed', 'restarting', 'resume-requested', 'stop-requested', 'stopped']),
    episode: Instant,
    lastActAt: Instant.optional(),
    restartAt: Instant.optional(),
    stopCause: z.string().min(1).optional(),
    stopBefore: z.object({ count: z.number().int().nonnegative(), last: z.string().min(1) }).optional(),
    restartWhy: z.string().optional(),
    pressedAt: Instant.optional(),
    messaged: z.enum(['delivered', 'undelivered']).optional(),
    message: z.string().optional(),
    attempts: z.number().int().nonnegative().optional(),
    stopAttempts: z.number().int().nonnegative().optional(),
    stopResult: z.string().optional(),
    told: z.boolean().optional(),
    closed: z.boolean().optional(),
    cause: z.literal('loop').optional(),
    source: z.literal('report').optional(),
    leadOwed: z
      .enum([
        'stopped',
        'kept',
        'unconfirmed',
        'words',
        'stop-unknown',
        'restart-unknown',
        'restart-stopped',
        'restart-refused',
      ])
      .optional(),
  })
  .superRefine((row, ctx) => {
    if ((row.phase === 'restarting' || row.phase === 'resume-requested') && row.restartAt === undefined)
      ctx.addIssue({ code: 'custom', message: 'A restart step requires its restart instant' });
    if (row.phase === 'resume-requested' && row.stopCause === undefined)
      ctx.addIssue({ code: 'custom', message: 'A resume intent requires its confirmed stop cause' });
  });
export type InterruptEpisode = z.infer<typeof InterruptEpisodeSchema>;
export const InterruptedRowsSchema = z.record(z.string(), InterruptEpisodeSchema);
