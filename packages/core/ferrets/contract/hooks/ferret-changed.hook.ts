import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { FerretIdSchema, FerretStateSchema } from '../ids.ts';

export const FerretChangedPayloadSchema = z.strictObject({
  ferret: FerretIdSchema,
  state: FerretStateSchema,
  previous: FerretStateSchema.optional(),
  /**
   * What changed besides the state. `archived`: the ferret left memory (its record is read from disk by id). `revived`: a write
   * or a pin brought an archived ferret back into memory, announced once, after the revival is durable (never `started`).
   */
  change: z.enum(['started', 'state', 'stopped', 'renamed', 'moved', 'archived', 'revived', 'removed']),
});
export type FerretChangedPayload = z.infer<typeof FerretChangedPayloadSchema>;

/** Updates, Warden, Tidy hear that a ferret changed, after Ferrets' write. */
export const FerretChanged = defineHook('ferret.changed', { mode: 'observe', payload: FerretChangedPayloadSchema });
