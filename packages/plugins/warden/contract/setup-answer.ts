import { policyRef } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * What a PERSON answered when the Warden's setup was put to them (`state/warden/setup-answer.json`):
 * `saved` = they saved a choice on the page or in `daemon setup`; `skipped` = they pressed Skip (rules only);
 * `declined` = they said No to the one offer. A machine with no record has had no answer, whatever `warden.yaml` says.
 */
export const WardenSetupAnswerSchema = z.enum(['saved', 'skipped', 'declined']);
export type WardenSetupAnswer = z.infer<typeof WardenSetupAnswerSchema>;

/** What `GET /v1/warden/setup-answer` says: `none` is no record at all (never answered, or the file was damaged). */
export const WardenSetupAnswerViewSchema = z.strictObject({
  answer: z.enum(['none', 'saved', 'skipped', 'declined']),
  /** When the person answered; absent for `none`. */
  at: InstantSchema.optional(),
});
export type WardenSetupAnswerView = z.infer<typeof WardenSetupAnswerViewSchema>;

/** What `PUT /v1/warden/setup-answer` takes: the answer, and nothing else (the daemon stamps the instant). */
export const WardenSetupAnswerBodySchema = z.strictObject({ answer: WardenSetupAnswerSchema });
export type WardenSetupAnswerBody = z.infer<typeof WardenSetupAnswerBodySchema>;

/** `state/warden/setup-answer.json`: one answer and its instant. */
export const WardenSetupAnswerFileSchema = z.strictObject({
  format: z.literal(1),
  answer: WardenSetupAnswerSchema,
  at: InstantSchema,
});
export type WardenSetupAnswerFile = z.infer<typeof WardenSetupAnswerFileSchema>;

/** What the audit log records of a setup answer: who wrote which answer (the word, nothing else). */
export const WARDEN_SETUP_ANSWERED_AUDIT = policyRef('audit', 'warden.setup-answered');
