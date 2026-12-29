import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

const AgeMs = z.number().int().positive();

/**
 * `delete-warning.json`: whether the owner was asked before ferrets are deleted by age, what they said, and how much of the week after it is
 * left. `deleteAfter` never worked for ferrets in the first 5.0 releases, so what is due can have piled up for months: the first time the owner
 * hears it first, and nothing goes before their yes. Kept over restarts, until the setting is off or shorter; a file that cannot be read deletes nothing.
 */
export const DeleteWarningSchema = z.discriminatedUnion('step', [
  /** Written before the item goes out, so a crash in between asks the owner again and never deletes unasked. */
  z.strictObject({ step: z.literal('telling'), afterMs: AgeMs }),
  /** The item `ask` is out, for this age: nothing goes, however long, until the owner says yes on it. */
  z.strictObject({ step: z.literal('told'), afterMs: AgeMs, ask: z.string().min(1) }),
  /** The owner closed the item with no yes: nothing goes, and they are asked again a week later. */
  z.strictObject({ step: z.literal('away'), afterMs: AgeMs, sinceMs: z.number().int() }),
  /**
   * The owner said yes: nothing goes while `leftMs` of the week is left, and only for the age they were told. `lookedAtMs`: up to when it is
   * counted. It is no end time, because a clock that leaps ahead would reach one at once.
   */
  z.strictObject({ step: z.literal('counting'), afterMs: AgeMs, leftMs: AgeMs, lookedAtMs: z.number().int() }),
  /** The week is over: the setting works as written for this age and any longer one. Off forgets it; a shorter age is asked afresh. */
  z.strictObject({ step: z.literal('begun'), afterMs: AgeMs }),
]);
export type DeleteWarningState = z.infer<typeof DeleteWarningSchema>;

export const DeleteWarningFile = defineState({
  name: 'delete-warning',
  path: 'delete-warning.json',
  store: 'json',
  format: 1,
  schema: DeleteWarningSchema,
  maxBytes: 4 * 1024, // one record, at most ~300 bytes
});
