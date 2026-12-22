import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { FerretIdSchema } from '../ids.ts';

/**
 * What `ferret.done` says: this ferret said `fy signal done`, with these words. `message` is the ferret's own text, as it
 * gave it (absent when it gave none); WHICH ferret is decided by the caller's credential, never by the body.
 */
export const FerretDonePayloadSchema = z.strictObject({
  ferret: FerretIdSchema,
  message: z.string().optional(),
});
export type FerretDonePayload = z.infer<typeof FerretDonePayloadSchema>;

/**
 * A ferret said `signal done` and Ferrets finished retiring it: the summary is written, the pane stopped and the
 * completion recorded. ONCE PER LAUNCH: a repeat delivery tells nobody, and a new launch of the ferret can finish again.
 * Observe: a taker never fails the signal, which is already recorded. Board records the done on the ferret's task, and a
 * quick task's done builds and finishes it. It carries only the words the ferret gave.
 */
export const FerretDone = defineHook('ferret.done', { mode: 'observe', payload: FerretDonePayloadSchema });
