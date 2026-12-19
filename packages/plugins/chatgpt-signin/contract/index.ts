import { defineState } from '@ferretry/kernel/contract';
import { defineSealedDocument } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import { LoginNameSchema } from './constants.ts';

export * from './constants.ts';

// ─── state (nothing secret) ───────────────────────────────────────────────────────────────────────────────────────

export const LoginRecordSchema = z.strictObject({
  /** The ISSUED client id (`oaiapp_…`), kept across sign-outs so a later sign-in reuses it. */
  clientId: z.string().min(1).max(200),
  /** The validated ID token's `sub`: the account identity. */
  subject: z.string().min(1).max(200),
  email: z.string().max(320).optional(),
  scopes: z.array(z.string().max(100)).max(32),
  /** Whether `chatgpt.tokens.use.direct` was granted. A sign-in without it is kept but spends nothing. */
  planUsage: z.boolean(),
  signedInAt: z.string().max(40),
  /** When the held access token expires (ISO); absent when signed out. */
  expiresAt: z.string().max(40).optional(),
  status: z.enum(['signed-in', 'signed-out']),
  /** Why it is signed out: a sentence chosen by this plugin. */
  sentence: z.string().max(300).optional(),
  /** The first sign-in of this registration with plan usage on, until the person has been told ("You're using your ChatGPT plan"). */
  firstSignIn: z.boolean().optional(),
  /** Set from a `subscription_sharing_usage_limit_exceeded` answer; cleared by the next successful refresh or answer. */
  limitReachedAt: z.string().max(40).optional(),
});
export type LoginRecord = z.infer<typeof LoginRecordSchema>;

export const AccountsFileSchema = z.strictObject({
  /** This machine's host id (`urn:uuid:<UUIDv4>`), chosen once before the first sign-in; opaque and not a credential. */
  hostId: z.string().max(80).optional(),
  logins: z.record(LoginNameSchema, LoginRecordSchema),
});
export type AccountsFile = z.infer<typeof AccountsFileSchema>;
export const EMPTY_ACCOUNTS: AccountsFile = Object.freeze({ logins: Object.freeze({}) });

export const CHATGPT_ACCOUNTS = defineState({
  name: 'accounts',
  path: 'accounts.json',
  store: 'json',
  // One small record per signed-in login (names, ids, times, no token); a write over the cap is refused with a sentence.
  maxBytes: 1024 * 1024,
  format: 1,
  schema: AccountsFileSchema,
});
/** Refresh tokens and retained ID tokens: this plugin's own sealed document, opened only by its refresh and revoke code. */
export const CHATGPT_TOKENS = defineSealedDocument({ name: 'tokens', path: 'tokens.json', stamped: true });

export * from './provider-plan.ts';
export * from './renew-client.ts';
export * from './usage-errors.ts';
export * from './wire.ts';
