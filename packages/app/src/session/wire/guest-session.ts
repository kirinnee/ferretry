/** A keyless request session bound to one public registry (§14). */
import { z } from 'zod';
import { SESSION_PROTOCOL_ID } from './constants.ts';
import { AppSessionSchema } from './device-proof.ts';

export const GuestRecordSchema = z.strictObject({
  t: z.literal('guest'),
  protocol: z.literal(SESSION_PROTOCOL_ID),
  registryId: z.string().min(1).max(64),
  appSession: AppSessionSchema,
});
export type GuestRecord = z.infer<typeof GuestRecordSchema>;
