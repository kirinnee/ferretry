import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { FerretIdSchema } from '../ids.ts';

/**
 * WHY a ferret's pane is being let go (additive; absent means the sender did not say):
 *
 * - `stop`: somebody asked for it to END (`stop`, the lead's tree, `signal done`): a pane that survives it is a failed stop;
 * - `replace`: a move or a restart is stopping the live pane to relaunch the ferret: a failure leaves the OLD ferret live
 *   and is no stop at all, so nothing may read it as one;
 * - `ended`: the pane was already proved gone or dead and the record is only being settled: nothing is stopped.
 */
export const FerretStoppingIntentSchema = z.enum(['stop', 'replace', 'ended']);
export type FerretStoppingIntent = z.infer<typeof FerretStoppingIntentSchema>;

/**
 * What `ferret.stopping` says: a stop of this ferret is being attempted. `intent` says which kind; `launch` is the identity
 * of the launch the attempt is of (the pane handle the record held, taken inside the ferret's own queue), so a caller can
 * later stop THAT launch and no newer one (`FerretsApi.stop`'s `only`). Absent when the ferret held no pane.
 */
export const FerretStoppingPayloadSchema = z.strictObject({
  ferret: FerretIdSchema,
  intent: FerretStoppingIntentSchema.optional(),
  launch: z.string().min(1).max(256).optional(),
});
export type FerretStoppingPayload = z.infer<typeof FerretStoppingPayloadSchema>;

/**
 * A stop of this ferret is being attempted: said BEFORE anything that can fail (a missing harness or runner, a harness
 * stop that throws), so it is heard whether or not the stop then succeeds. Conversation zeroes the ferret's decrypted
 * attachments on it (today's `releasingAttachmentsOnStop`, a `finally` around the stop): a half-stopped ferret holding
 * a decrypted document is the case worth failing closed for. `ferret.changed` still follows a stop that succeeds.
 *
 * It is also said for a pane a move or restart REPLACES and for a record settled over a pane already gone; `intent` tells
 * them apart, and a listener that acts only on a real stop reads `intent === 'stop'` and nothing else.
 */
export const FerretStopping = defineHook('ferret.stopping', { mode: 'observe', payload: FerretStoppingPayloadSchema });
