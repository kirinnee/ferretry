import { z } from 'zod';
import { AccountIdSchema } from './account-ids.ts';

/** Derived owner-only facts. No value, digest, prefix or length is part of this wire. */
export const AccountHealthSchema = z.strictObject({
  reused: z.array(AccountIdSchema),
  strength: z.enum(['weak', 'fair', 'good', 'unchecked']),
  old: z.boolean(),
  twoFactorAvailable: z.boolean(),
});
export type AccountHealth = z.infer<typeof AccountHealthSchema>;
export const AccountsHealthSchema = z.strictObject({
  v: z.literal(1),
  accounts: z.record(AccountIdSchema, AccountHealthSchema),
});
export type AccountsHealth = z.infer<typeof AccountsHealthSchema>;
