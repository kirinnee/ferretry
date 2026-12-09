/**
 * The bodies of the `/v1/loops` routes: what `fy loop` and the app send, and what the daemon answers. Strict, so a typo is
 * a 400. A write answers what the kernel's config writer did (`applied` or `held`), never a bare "ok": the caller must be
 * able to say "waits for the owner".
 */
import { BoardProjectIdSchema } from '@ferretry/plugin-board/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { LoopIdSchema, RunIdSchema } from './ids.ts';
import { LoopBudgetSchema, LoopFileSchema, LoopReportSchema, LoopStopSchema, LoopTriggerSchema } from './loop-file.ts';
import { LoopTemplateIdSchema } from './templates.ts';
import { LoopRowSchema, LoopSummarySchema } from './wire.ts';

const MAX_LIST = 100;

/** `new`: a template and/or the fields. What the template does not fill, the request must. */
export const LoopNewRequestSchema = z.strictObject({
  template: LoopTemplateIdSchema.optional(),
  project: BoardProjectIdSchema,
  runtime: LoopFileSchema.shape.runtime,
  title: LoopFileSchema.shape.title.optional(),
  goal: LoopFileSchema.shape.goal.optional(),
  brief: LoopFileSchema.shape.brief.optional(),
  on: LoopTriggerSchema.optional(),
  tz: LoopFileSchema.shape.tz,
  card: LoopFileSchema.shape.card,
  /** The file name under `config/loops/`; derived from the title when absent. */
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)
    .optional(),
});
export type LoopNewRequest = z.infer<typeof LoopNewRequestSchema>;

/** `edit`: top-level keys to change. `null` removes an optional key. A change that loosens is held for the owner. */
export const LoopEditRequestSchema = z
  .strictObject({
    title: LoopFileSchema.shape.title,
    goal: LoopFileSchema.shape.goal,
    brief: LoopFileSchema.shape.brief,
    runtime: LoopFileSchema.shape.runtime,
    on: LoopTriggerSchema,
    tz: LoopFileSchema.shape.tz.nullable(),
    card: LoopFileSchema.shape.card.nullable(),
    report: LoopReportSchema,
    enabled: z.boolean(),
  })
  .partial()
  .refine(edit => Object.keys(edit).length > 0, 'name at least one thing to change');
export type LoopEditRequest = z.infer<typeof LoopEditRequestSchema>;

/** `tighten`: new values, each of which must be STRICTLY tighter than the loop's now (else the daemon says "use edit"). */
export const LoopTightenRequestSchema = z
  .strictObject({
    budget: LoopBudgetSchema,
    stop: LoopStopSchema,
  })
  .partial()
  .refine(
    body => Object.keys(body.budget ?? {}).length + Object.keys(body.stop ?? {}).length > 0,
    'name at least one value to lower',
  );
export type LoopTightenRequest = z.infer<typeof LoopTightenRequestSchema>;

/** `settings`: dotted keys to set (numbers) or remove; an edit that raises anything is held. */
export const LoopSettingsPatchSchema = z
  .strictObject({
    set: z.record(z.string().min(1).max(64), z.number()).default({}),
    unset: z.array(z.string().min(1).max(64)).max(16).default([]),
  })
  .refine(patch => Object.keys(patch.set).length + patch.unset.length > 0, 'name at least one setting to change');
export type LoopSettingsPatch = z.infer<typeof LoopSettingsPatchSchema>;

export const LoopListQuerySchema = z.strictObject({
  project: BoardProjectIdSchema.optional(),
  /** When the viewer's day began (their zone, not the daemon's); absent reads as the last 24 hours. Not a delta cursor. */
  dayStart: InstantSchema.optional(),
  cursor: z.string().min(1).max(256).optional(),
  limit: z.number().int().min(1).max(MAX_LIST).default(25),
});
export type LoopListQuery = z.infer<typeof LoopListQuerySchema>;

/** What a write did: `applied` is in effect now, `held` waits for the owner (the sentences say what widened). */
export const LoopWriteAnswerSchema = z.strictObject({
  id: LoopIdSchema,
  slug: z.string(),
  outcome: z.enum(['applied', 'held']),
  sentences: z.array(z.string()),
});
export type LoopWriteAnswer = z.infer<typeof LoopWriteAnswerSchema>;

/** `settings`: what is in effect, whether a file is, and the defaults it falls back to. */
export const LoopSettingsAnswerSchema = z.strictObject({
  scope: z.union([BoardProjectIdSchema, z.literal('machine')]),
  file: z.enum(['absent', 'valid', 'invalid', 'held']),
  settings: z.record(z.string(), z.unknown()),
  defaults: z.record(z.string(), z.unknown()),
  /** Set when a write was made: `held` waits for the owner. */
  outcome: z.enum(['applied', 'held']).optional(),
  sentences: z.array(z.string()).default([]),
});
export type LoopSettingsAnswer = z.infer<typeof LoopSettingsAnswerSchema>;

export const LoopHaltRequestSchema = z.strictObject({ action: z.enum(['halt', 'clear']) });
export type LoopHaltRequest = z.infer<typeof LoopHaltRequestSchema>;

/** The brake: when it was pulled and by whom; `null` while loops may start. */
export const LoopHaltAnswerSchema = z.strictObject({
  halted: z.strictObject({ at: z.number().int(), by: z.string() }).nullable(),
});
export type LoopHaltAnswer = z.infer<typeof LoopHaltAnswerSchema>;

/** The list's answer: a page of loops, each one's summary (keyed by loop id), and whether the brake is pulled. */
export const LoopListAnswerSchema = z.strictObject({
  rows: z.array(LoopRowSchema),
  nextCursor: z.string().nullable(),
  summaries: z.record(LoopIdSchema, LoopSummarySchema),
  halted: LoopHaltAnswerSchema.shape.halted,
});
export type LoopListAnswer = z.infer<typeof LoopListAnswerSchema>;

/** What "Run now" answers once the runner (L2) accepts it: the run it queued. Until then the route answers 501. */
export const LoopRunNowAnswerSchema = z.strictObject({ id: LoopIdSchema, runId: RunIdSchema });
export type LoopRunNowAnswer = z.infer<typeof LoopRunNowAnswerSchema>;
