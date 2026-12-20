import type { SyncVersion } from '@ferretry/kernel/contract';
import { JsonValueSchema } from '@ferretry/std';
import { z } from 'zod';

/** What the daemon sends on `GET /v1/sync` (relay protocol §14, "Device Sync"), proved before anything trusts it. */

const VersionSchema = z.strictObject({ epoch: z.number().int().min(0), seq: z.number().int().min(0) });
const ChangeSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('patch'), patch: z.array(JsonValueSchema) }),
  z.strictObject({ op: z.literal('append'), items: z.array(JsonValueSchema) }),
  z.strictObject({ op: z.literal('text'), text: z.string() }),
  z.strictObject({
    op: z.literal('gap'),
    reason: z.enum(['reconnect', 'too-large', 'source-rotated']),
    filledBy: z.string().optional(),
  }),
]);

const DaemonFrameSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('sync-change'), object: z.string(), version: VersionSchema, change: ChangeSchema }),
  z.strictObject({
    t: z.literal('sync-reset'),
    object: z.string(),
    version: VersionSchema,
    snapshot: JsonValueSchema,
    more: z.boolean(),
  }),
  z.strictObject({ t: z.literal('sync-idle'), object: z.string(), version: VersionSchema }),
  z.strictObject({ t: z.literal('sync-gone'), object: z.string() }),
]);
export type DaemonFrame = z.infer<typeof DaemonFrameSchema>;

/** One frame from the daemon, or `undefined` for anything that is not one (the store then treats the link as broken). */
export function parseDaemonFrame(frame: string | Uint8Array): DaemonFrame | undefined {
  if (typeof frame !== 'string') return undefined;
  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return undefined;
  }
  const parsed = DaemonFrameSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** The text of a `sync-subscribe`: each object and the version this device holds for it, or `none`. */
export function subscribeText(
  objects: readonly { readonly id: string; readonly from: SyncVersion | 'none' }[],
): string {
  return JSON.stringify({ t: 'sync-subscribe', objects });
}

export function unsubscribeText(objects: readonly string[]): string {
  return JSON.stringify({ t: 'sync-unsubscribe', objects });
}
