import { z } from 'zod';
import { RetentionAgeSchema } from './retention-config.ts';

/**
 * The wire of `fy purge` (CORE-20): `GET /v1/retention/due` is the dry run, `POST /v1/retention/purge` deletes what the dry
 * run lists. One shape each way, owned here, read by the route, the CLI and the tests.
 */

/** `olderThan`: `0` (everything archived) or an age like `30d`; `kind` names one kind, or all when absent. */
export const PurgeAskSchema = z.strictObject({
  kind: z.string().min(1).max(64).optional(),
  olderThan: z.union([z.literal('0'), RetentionAgeSchema.refine(age => age !== 'off', 'an age, not off')]).optional(),
});
export type PurgeAsk = z.infer<typeof PurgeAskSchema>;

const CandidateSchema = z.strictObject({ id: z.string(), due: z.string() });

export const RetentionDueViewSchema = z.strictObject({
  kinds: z.array(z.strictObject({ kind: z.string(), items: z.array(CandidateSchema), more: z.boolean() })),
});
export type RetentionDueView = z.infer<typeof RetentionDueViewSchema>;

export const RetentionPurgeViewSchema = z.strictObject({
  kinds: z.array(
    z.strictObject({
      kind: z.string(),
      deleted: z.number().int().nonnegative(),
      gone: z.number().int().nonnegative(),
      skipped: z.array(z.strictObject({ id: z.string(), why: z.string(), sentence: z.string() })),
      more: z.boolean(),
    }),
  ),
});
export type RetentionPurgeView = z.infer<typeof RetentionPurgeViewSchema>;
