import { InstantSchema } from '@ferretry/std';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * What was asked of one ferret: `state/ferrets/<ferret>/over-asked.json`, one record of TWO PARTS, one for each asker, and each
 * writes only its own (the Warden's claim never wipes the judge's question, so the same work is never asked twice). Its own
 * small file, never `ferret.json` (a new field there rewrites every ferret). It is written BEFORE a question is handed over, and
 * it is what keeps a restarted daemon from asking twice and the Warden's "Are you done?" and the over-judge's question from
 * ever being both for one idle. The wait's lease and the turn ends seen are NOT kept: a restart forgets who waits and the
 * next poll renews it.
 */
const OverPartSchema = z.strictObject({
  /** When the claim was written (the daemon's clock). It names the question: `overQuestionKey`. */
  at: InstantSchema,
  /** When Mailbox typed it (its receipt's `at`; never "queued"). Absent until then. */
  deliveredAt: InstantSchema.optional(),
  /** When Mailbox REFUSED it. The question was never put; it is tried again once an idle began after this. */
  refusedAt: InstantSchema.optional(),
});

export const OverAskedSchema = z.strictObject({
  /** `FerretRecord.launchCount` when it was claimed (0 when the record has none). */
  launch: z.number().int().nonnegative(),
  /** The over-judge's own question: the judge writes this part and only this part. */
  over: OverPartSchema.optional(),
  /** The Warden's claim of an idle (its "Are you done?"): when it was made. It holds a NEW judge question back while it is not spent. */
  warden: z.strictObject({ at: InstantSchema }).optional(),
});
export type OverAsked = z.infer<typeof OverAskedSchema>;

export const OverAskedFiles = defineState({
  name: 'over-asked',
  path: '*/over-asked.json',
  store: 'json',
  format: 1,
  schema: OverAskedSchema,
  maxBytes: 1024, // one record, at most ~300 bytes
  mode: 0o600,
});
