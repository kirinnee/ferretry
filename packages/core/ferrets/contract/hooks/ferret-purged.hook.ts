import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { FerretIdSchema } from '../ids.ts';

/** A purge committed `done`. Consumers remove their own per-ferret state idempotently. */
export const FerretPurged = defineHook('ferret.purged', {
  mode: 'observe',
  payload: z.strictObject({ ferret: FerretIdSchema }),
});
