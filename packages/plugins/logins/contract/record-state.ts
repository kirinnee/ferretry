import { z } from 'zod';

/**
 * THE FILE OF `state/logins/record.json`. It stands apart on purpose: `index.ts` does NOT give it out, because every schema a
 * contract gives out counts in the contract's sum, and a stored file no other plugin reads must not close the parts that read Logins.
 * Only `LOGINS_RECORD` imports it.
 */

/** One window of the last reading: percent used and when it resets (epoch milliseconds), each only where the maker said it. */
const RecordWindowSchema = z.strictObject({
  usedPercent: z.number().min(0).max(100).optional(),
  resetAt: z.number().int().nonnegative().optional(),
});

/**
 * What Logins keeps of the LAST FREE READ of each login it holds (`store: ferretry`), so a restart of the daemon does not empty
 * the numbers: per login the two windows, when it was read and by what (`readBy`: the maker's own usage answer). Login ids,
 * percentages and instants only — never a key, a digest of one, or an address. Written by Logins alone; a login of the
 * person's own terminal is not in it. A file that cannot be read reads as "never read", and the next read replaces it.
 */
export const LoginRecordStateSchema = z.strictObject({
  format: z.literal(1),
  logins: z.record(
    z.string().min(1),
    z.strictObject({
      readAt: z.number().int().nonnegative(),
      readBy: z.enum(['anthropic-usage', 'codex-usage']),
      fiveHour: RecordWindowSchema.optional(),
      weekly: RecordWindowSchema.optional(),
    }),
  ),
});
export type LoginRecordState = z.infer<typeof LoginRecordStateSchema>;
