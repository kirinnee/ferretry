import { z } from 'zod';
import { SignInIdSchema } from './account-ids.ts';
import { AccountRefSchema, PlaceSchema } from './accounts.ts';
import { InstantSchema } from './foreign.ts';
import { HeldForgottenSchema, IdentityKeySchema, IdentityLinkHowSchema, MAX_IDENTITY_LINKS } from './identity-links.ts';

/**
 * WHERE EACH ACCOUNT LIVES, as the OWNER reads it (`GET /v1/accounts/identity-links`): the graph's edges joined to the
 * sign-ins and accounts they name, so a screen can say "GitHub, signed in through Google alice, lives in `work`, seen
 * 2 h ago" without a second read. Names, places, keys and times only: there is no field for a credential, a token, a
 * cookie, a password's presence or anything a browser profile holds. A ferret reads `account_hint` instead.
 */
const IdentityLinkRowSchema = z.strictObject({
  signIn: SignInIdSchema,
  /** The account the sign-in is for: its handle and label. */
  account: AccountRefSchema,
  place: PlaceSchema,
  /** The browser identity the sign-in is live in (a folder-safe key Browsers owns). */
  identity: IdentityKeySchema,
  seenAt: InstantSchema,
  how: IdentityLinkHowSchema,
  /** The last time a page showed this sign-in signed out in this identity. */
  lastSeenSignedOut: InstantSchema.optional(),
  /** The provider account the sign-in goes through (Google alice), when it signs in with one. */
  via: AccountRefSchema.optional(),
});
export type IdentityLinkRow = z.infer<typeof IdentityLinkRowSchema>;

export const IdentityLinksViewSchema = z.strictObject({
  v: z.literal(1),
  links: z.array(IdentityLinkRowSchema).max(MAX_IDENTITY_LINKS).readonly(),
  forgotten: z.array(HeldForgottenSchema).max(MAX_IDENTITY_LINKS).readonly().optional(),
});
export type IdentityLinksView = z.infer<typeof IdentityLinksViewSchema>;

/** `DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity`: the edge is gone; no account, sign-in or login is. */
export const ForgottenIdentityLinkSchema = z.strictObject({
  signIn: SignInIdSchema,
  identity: IdentityKeySchema,
  forgotten: z.boolean(),
});
export type ForgottenIdentityLink = z.infer<typeof ForgottenIdentityLinkSchema>;

/** Link only the forgetting the owner saw, never a newer one. */
export const LinkAgainRequestSchema = z.strictObject({ forgottenAt: InstantSchema });
export const LinkedAgainIdentitySchema = z.strictObject({
  signIn: SignInIdSchema,
  identity: IdentityKeySchema,
  linked: z.literal(true),
});
