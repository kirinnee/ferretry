import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** Metadata only. Tool installs supply this same seam (Tools' time-left runner), never their credential. */
export interface OvernightCredential {
  readonly id: string;
  readonly name: string;
  readonly expiresAt?: string;
  readonly renewable: boolean;
  /** Where the row leads: an MCP connection (the default) or a tool install. */
  readonly kind?: 'mcp' | 'tool';
  /** Its time left could not be read: listed with no time to name (or the last good one), self-maintaining or not. */
  readonly unreadable?: true;
  /** An eligible tool is awaiting its first completed check. */
  readonly pending?: true;
}

export const EveningRowSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Absent only on a row whose time left could not be read and has no earlier reading. */
  expiresAt: InstantSchema.optional(),
  ends: z.string().min(1).optional(),
  /** Absent: an MCP connection. */
  kind: z.enum(['mcp', 'tool']).optional(),
  unreadable: z.literal(true).optional(),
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
