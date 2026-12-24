import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { LoopRunMembershipSchema } from '../hooks/loop-start.hook.ts';

/** A separate stamp: ferret.json's stored shape stays exactly as it was. Ending is durable, never a deletion. */
const LoopRunStampSchema = z.discriminatedUnion('state', [
  LoopRunMembershipSchema.extend({ state: z.literal('active'), home: z.string().min(1).max(256) }),
  z.strictObject({ state: z.literal('ended'), home: z.string().min(1).max(256) }),
]);
export const FerretLoopRunFiles = defineState({
  name: 'loop-run',
  path: '*/loop-run.json',
  store: 'json',
  format: 1,
  mode: 0o600,
  maxBytes: 1024,
  schema: LoopRunStampSchema,
  onDamaged: {
    narrower: 'this ferret cannot start or resume; the stamp reader treats an existing unreadable file as inside a run',
  },
});
