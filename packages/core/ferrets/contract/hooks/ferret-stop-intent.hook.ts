import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { FerretIdSchema } from '../ids.ts';

/**
 * WHY a ferret's pane is being let go:
 *
 * - `stop`: somebody asked for it to END (`stop`, the lead's tree, `signal done`): a pane that survives it is a failed stop;
 * - `replace`: a move or a restart is stopping the live pane to relaunch the ferret: a failure leaves the OLD ferret live
 *   and is no stop at all, so nothing may read it as one;
 * - `ended`: the pane was already proved gone or dead and the record is only being settled: nothing is stopped.
 */
export const FerretStopIntentSchema = z.enum(['stop', 'replace', 'ended']);
export type FerretStopIntent = z.infer<typeof FerretStopIntentSchema>;

/**
 * What `ferret.stop_intent` says: `intent` is which kind of let-go this is; `launch` is the identity of the launch it is
 * of (the pane handle the record held, read inside the ferret's own queue), so a caller can later stop THAT launch and no
 * newer one (`FerretsApi.stop`'s `only`). Absent when the ferret held no pane.
 */
export const FerretStopIntentPayloadSchema = z.strictObject({
  ferret: FerretIdSchema,
  intent: FerretStopIntentSchema,
  launch: z.string().min(1).max(256).optional(),
});
export type FerretStopIntentPayload = z.infer<typeof FerretStopIntentPayloadSchema>;

/**
 * Said at the very moment `ferret.stopping` is, in the same step and order, before the pane is stopped or replaced, so
 * it is heard whether or not the stop then succeeds. `ferret.stopping` keeps saying only WHO; this says WHY. A conditional
 * stop that Ferrets refuses says neither. A listener acts only on `intent: 'stop'` when it means a stop.
 */
export const FerretStopIntent = defineHook('ferret.stop_intent', {
  mode: 'observe',
  payload: FerretStopIntentPayloadSchema,
});
