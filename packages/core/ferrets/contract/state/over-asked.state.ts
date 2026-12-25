import { InstantSchema } from '@ferretry/std';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { TURN_QUESTION_ASKERS } from '../over-without-done.ts';

/**
 * What was asked of one ferret: `state/ferrets/<ferret>/over-asked.json`, one record, replaced by the next question. Its own
 * small file, never `ferret.json` (a new field there rewrites every ferret). It is written BEFORE a question is handed over, and
 * it is what keeps a restarted daemon from asking twice and the Warden's "Are you done?" and the over-judge's question from
 * ever being both for one idle. The wait's lease and the turn ends seen are NOT kept: a restart forgets who waits and the
 * next poll renews it.
 */
export const OverAskedSchema = z.strictObject({
  by: z.enum(TURN_QUESTION_ASKERS),
  /** `FerretRecord.launchCount` when it was claimed (0 when the record has none). */
  launch: z.number().int().nonnegative(),
  /** When the claim was written (the daemon's clock). It names the question: `overQuestionKey`. */
  at: InstantSchema,
  /** The over-judge's question only: when Mailbox typed it (its receipt's `at`; never "queued"). Absent until then. */
  deliveredAt: InstantSchema.optional(),
  /** The over-judge's question only: when Mailbox REFUSED it. The question was never put; it is tried again once an idle began after this. */
  refusedAt: InstantSchema.optional(),
});
export type OverAsked = z.infer<typeof OverAskedSchema>;

export const OverAskedFiles = defineState({
  name: 'over-asked',
  path: '*/over-asked.json',
  store: 'json',
  format: 1,
  schema: OverAskedSchema,
  maxBytes: 1024, // one record, at most ~200 bytes
  mode: 0o600,
});
