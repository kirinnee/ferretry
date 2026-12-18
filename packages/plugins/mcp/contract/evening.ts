import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** Metadata only. Tool installs can supply this same seam when their sign-in store lands. */
export interface OvernightCredential {
  readonly id: string;
  readonly name: string;
  readonly expiresAt?: string;
  readonly renewable: boolean;
}

export const EveningRowSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  expiresAt: InstantSchema,
  ends: z.string().min(1),
});
export const EveningSnapshotSchema = z.strictObject({
  day: z.iso.date(),
  timeZone: z.string().min(1),
  rows: z.array(EveningRowSchema),
  sent: z.boolean(),
});
export type EveningSnapshot = z.infer<typeof EveningSnapshotSchema>;
export const EveningStateSchema = z.strictObject({
  format: z.literal(1),
  nights: z.array(EveningSnapshotSchema).max(32),
});
export type EveningState = z.infer<typeof EveningStateSchema>;

/** A snapshot is recorded before raising: retries after a crash reuse precisely the same ask. */
export const MCP_EVENING_STATE = defineState({
  name: 'evening',
  path: 'evening.json',
  store: 'json',
  format: 1,
  maxBytes: 1024 * 1024,
  schema: EveningStateSchema,
});

export const eveningKey = (day: string): string => `mcp.evening:${day}`;
