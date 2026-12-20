import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { AcpHarnessEntrySchema } from './harness-entry.ts';

/** The launch scope granted by the registry target. The registry adapter narrows its target into this form. */
export const AcpEntryScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('machine') }),
  z.strictObject({ kind: z.literal('project'), root: z.string().startsWith('/').min(1).max(4096) }),
  z.strictObject({ kind: z.literal('runtime'), runtime: z.string().min(1).max(128) }),
]);
export type AcpEntryScope = z.infer<typeof AcpEntryScopeSchema>;

/** Written only by an approved registry part's apply; removal and rollback revoke it. */
export const AcpInstalledHarnessSchema = z.strictObject({
  entry: AcpHarnessEntrySchema,
  scope: AcpEntryScopeSchema,
  /** The registry part and destination that own this row, preventing another install from overwriting it. */
  owner: z.string().min(1).max(4096),
  /** The verified origin supplied by the registry only after its approval path succeeds. */
  provenance: z.json(),
});
export type AcpInstalledHarness = z.infer<typeof AcpInstalledHarnessSchema>;

export const ACP_HARNESS_ENTRIES = defineState({
  name: 'harness-entries',
  path: 'harness-entries.json',
  store: 'json',
  format: 1,
  maxBytes: 8 * 1024 * 1024,
  schema: z.strictObject({ entries: z.array(AcpInstalledHarnessSchema).max(256) }),
  onDamaged: 'subsystem',
});
