import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/**
 * `delete-warning.json`: whether the owner was told that ferrets will be deleted by age, and since when that runs. `deleteAfter` never
 * worked for ferrets in the first 5.0 releases, so what is due can have piled up for months: the first time, the owner hears it a week
 * before the first one goes. Once for a home, kept over restarts; a file that cannot be read deletes nothing.
 */
export const DeleteWarningSchema = z.discriminatedUnion('step', [
  /** Written before the notice goes out, so a crash in between tells the owner again and never deletes untold. */
  z.strictObject({ step: z.literal('telling'), afterMs: z.number().int().positive(), startsAtMs: z.number().int() }),
  /** The notice is out: nothing goes before `startsAtMs`, and only for the age the owner was told. */
  z.strictObject({ step: z.literal('told'), afterMs: z.number().int().positive(), startsAtMs: z.number().int() }),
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
