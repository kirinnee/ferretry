/**
 * The refresher's status on a login's view, kept out of `wire.ts` so that file stays under its declared size
 * (docs/design/harness-login.md "The refresher"). No token, no output: times and one closed word only.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * What the refresher's last attempt on a login did: `renewed` (the harness's own refresh ran and the login's record moved),
 * `no_change` (it ran and nothing moved), `failed` (it could not be run or was refused), `needs_you` (this harness has no refresh
 * that runs without a person, so none was tried).
 */
export const LoginRenewalResultSchema = z.enum(['renewed', 'no_change', 'failed', 'needs_you']);
export type LoginRenewalResult = z.infer<typeof LoginRenewalResultSchema>;

/** The refresher's view of one login: when it next renews it, and what the last attempt did. */
export const LoginRenewalSchema = z.strictObject({
  /** When a renewal is next due (or, for `needs_you`, when the login needs a person). Absent when its expiry cannot be told. */
  nextAt: InstantSchema.optional(),
  last: z.strictObject({ at: InstantSchema, result: LoginRenewalResultSchema }).optional(),
});
export type LoginRenewal = z.infer<typeof LoginRenewalSchema>;
