import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

const AgeMs = z.number().int().positive();

/**
 * `delete-warning.json`: whether the owner was told that ferrets will be deleted by age, whether they saw it, and since when that runs.
 * `deleteAfter` never worked for ferrets in the first 5.0 releases, so what is due can have piled up for months: the first time, the owner
 * hears it first, and the week begins when they have SEEN it. Once for a home, kept over restarts; a file that cannot be read deletes nothing.
 */
export const DeleteWarningSchema = z.discriminatedUnion('step', [
  /** Written before the notice goes out, so a crash in between tells the owner again and never deletes untold. */
  z.strictObject({ step: z.literal('telling'), afterMs: AgeMs }),
  /** The notice `ask` is out, for this age: nothing goes, however long, until the owner has seen it. */
  z.strictObject({ step: z.literal('told'), afterMs: AgeMs, ask: z.string().min(1) }),
  /**
   * The owner has seen it: nothing goes while `leftMs` of the week is left, and only for the age they were told. `lookedAtMs`: up to when it is
   * counted. It is no end time, because a clock that leaps ahead would reach one at once.
   */
  z.strictObject({ step: z.literal('seen'), afterMs: AgeMs, leftMs: AgeMs, lookedAtMs: z.number().int() }),
  /** The week is over: from here the setting works as written. */
  z.strictObject({ step: z.literal('begun') }),
]);
export type DeleteWarningState = z.infer<typeof DeleteWarningSchema>;

export const DeleteWarningFile = defineState({
  name: 'delete-warning',
  path: 'delete-warning.json',
  store: 'json',
  format: 1,
  schema: DeleteWarningSchema,
});
