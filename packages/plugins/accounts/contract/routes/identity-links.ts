import { z } from 'zod';
import { AccountIdSchema, SignInIdSchema } from './account-ids.ts';
import { InstantSchema } from './foreign.ts';
import { LoginDomainSchema, MAX_LOGIN_ENTRIES, oneLine } from './login-entries.ts';

/**
 * THE ACCOUNT → BROWSER-IDENTITY GRAPH (W-124). An EDGE says "sign-in S is live in browser identity I, seen at T".
 * Accounts' own `method.via` edge says "S signs in through provider account G"; following both gives the chain
 * "GitHub → via Google G → identity `work`". Accounts owns the edges because it owns sign-ins; Browsers owns the
 * identity KEYS (`IdentityKeySchema`) and only reports facts.
 *
 * A record holds keys, ids and times, never a value, a cookie or a page's text.
 */

/**
 * A browser identity's key, spelled as Browsers owns it (`BROWSER_IDENTITY_KEY_PATTERN`). A plugin contract may not
 * import another's (`contract-graph`), so the pattern is held here and a test pins the two to one source
 * (`tests/unit/wire/identity-links.test.ts`): a key that is not a folder-safe short name cannot enter the graph.
 */
export const IDENTITY_KEY_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;
export const IdentityKeySchema = z.string().regex(IDENTITY_KEY_PATTERN);

/** How an edge came to be known: a saved fill that worked, a round trip through the provider, or the owner's word. */
export const IdentityLinkHowSchema = z.enum(['filled', 'provider-round-trip', 'owner']);

/** One edge: sign-in `signIn` is live in `identity`. A sign-in may be live in several identities, never twice in one. */
const IdentityLinkSchema = z.strictObject({
  signIn: SignInIdSchema,
  identity: IdentityKeySchema,
  seenAt: InstantSchema,
  how: IdentityLinkHowSchema,
  /** The last time a page showed this sign-in signed OUT in this identity (recovery's trigger). */
  lastSeenSignedOut: InstantSchema.optional(),
});
export type IdentityLink = z.infer<typeof IdentityLinkSchema>;

export const MAX_IDENTITY_LINKS = 1_024;
export const MAX_IDENTITY_LINK_PROPOSALS = 32;
export const IDENTITY_LINK_WHY_MAX_LENGTH = 300;

/** A ferret's word that "S lives in I", held until the owner decides. It is NOT an edge: nothing reads it as one. */
const IdentityLinkProposalSchema = z.strictObject({
  signIn: SignInIdSchema,
  identity: IdentityKeySchema,
  why: oneLine(IDENTITY_LINK_WHY_MAX_LENGTH),
  proposedAt: InstantSchema,
});
export type IdentityLinkProposal = z.infer<typeof IdentityLinkProposalSchema>;

/**
 * An edge the owner FORGOT. It stays forgotten until the owner links it again on purpose: a later fill that would have
 * noticed it asks the owner instead (`identity-relink`). `forgottenAt` names this forgetting, so each one asks once.
 */
export const HeldForgottenSchema = z.strictObject({
  signIn: SignInIdSchema,
  identity: IdentityKeySchema,
  forgottenAt: InstantSchema,
});
export type ForgottenEdge = z.infer<typeof HeldForgottenSchema>;

/** `state/accounts/identity-links.json` (format 1, mode 0600). */
export const IdentityLinksDocumentSchema = z.strictObject({
  format: z.literal(1),
  links: z.array(IdentityLinkSchema).max(MAX_IDENTITY_LINKS).readonly(),
  /** Absent: nothing is forgotten. */
  forgotten: z.array(HeldForgottenSchema).max(MAX_IDENTITY_LINKS).readonly().optional(),
  proposals: z.array(IdentityLinkProposalSchema).max(MAX_IDENTITY_LINK_PROPOSALS).readonly().default([]),
});
export type IdentityLinksDocument = z.infer<typeof IdentityLinksDocumentSchema>;

/**
 * Which identity a site's sign-in lives in, as a ferret may read it: the one identity (and the provider accounts the
 * sign-in goes through to reach it), or several identities, or one identity under several accounts, which are NEVER
 * resolved by a silent pick. Absent from a hint: none.
 */
export const IdentityAnswerSchema = z.union([
  z.strictObject({
    identity: IdentityKeySchema,
    /** The provider accounts between the site's sign-in and the identity, nearest first. Empty: it is held directly. */
    via: z.array(AccountIdSchema).max(8).readonly(),
  }),
  /** Several identities hold it. The bound is the one the graph's own edges hold: it can never name more identities than it has. */
  z.strictObject({ ambiguous: z.array(IdentityKeySchema).min(2).max(MAX_IDENTITY_LINKS).readonly() }),
  /** One identity holds it, but under more than one account's sign-in: which account to sign in as is the owner's to say. */
  z.strictObject({
    identity: IdentityKeySchema,
    ambiguousAccounts: z.array(AccountIdSchema).min(2).max(MAX_LOGIN_ENTRIES).readonly(),
  }),
]);
export type IdentityAnswer = z.infer<typeof IdentityAnswerSchema>;

/** The longest host trail one notice carries: a login that goes through a provider and back is a handful of hops. */
const MAX_NOTICE_TRAIL = 8;

/** The daemon's own page id, never an agent-chosen page name. */
const NoticePageSchema = z
  .string()
  .max(128)
  .regex(/^(?:[a-z][a-z0-9-]{0,31}-)?pg-[1-9a-z][0-9a-z]*$/u);

/** The identity encoded by a validated page id (Browsers owns this spelling; the wire test pins it). */
export function noticePageIdentity(page: string): string {
  const tag = page.lastIndexOf('pg-');
  return tag === 0 ? 'agent' : page.slice(0, tag - 1);
}

const NoticeLifetimeSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9-]+$/u);

/** Successful saved delivery, emitted by the Vault AFTER the target answered `typed`. Never a value lookup. */
export const SavedFillNoticeSchema = z.strictObject({
  kind: z.literal('filled'),
  account: AccountIdSchema,
  page: NoticePageSchema,
  lifetime: NoticeLifetimeSchema,
  host: LoginDomainSchema,
  at: InstantSchema,
});
export type SavedFillNotice = z.infer<typeof SavedFillNoticeSchema>;

/**
 * How long after a run ended its signed-in report may still be taken: the Save question stands until the run's hold ends (15
 * minutes after the first value was pressed, and the run ended after that press), and the report is sent when the owner
 * saves, so it is taken up to those 15 minutes plus one for the clocks and the save itself.
 */
export const SIGNED_IN_NOTICE_MAX_AGE_MS = 16 * 60_000;

/**
 * A sign-in run that WORKED, after its account was saved: the page is signed in at this host. Names and times only. The run has
 * already proved it (the site moved on and the page showed no login), so nothing waits for a page to move. `at` is when the run
 * ended. It never enters as a page notice: it is kind-tagged, and the Vault refuses a kind-tagged report from Browsers.
 */
export const SignedInNoticeSchema = z.strictObject({
  kind: z.literal('signed-in'),
  account: AccountIdSchema,
  page: NoticePageSchema,
  lifetime: NoticeLifetimeSchema,
  host: LoginDomainSchema,
  at: InstantSchema,
});
export type SignedInNotice = z.infer<typeof SignedInNoticeSchema>;

/** A page ended (including a worker exit): pending deliveries must not survive reuse of its worker-local id. */
export const PageClosedNoticeSchema = z
  .strictObject({
    page: NoticePageSchema,
    lifetime: NoticeLifetimeSchema,
    identity: IdentityKeySchema,
    closed: z.literal(true),
    at: InstantSchema,
  })
  .refine(notice => noticePageIdentity(notice.page) === notice.identity);

/**
 * WHAT BROWSERS REPORTS ABOUT ONE PAGE (the optional `noticed` member of `input.saved`): the identity's key, the host the
 * page's top frame is on, the hosts it passed through to get there (oldest first, the last is `host`) and whether the
 * address changed since the last report. Keys, hosts and a time only: never an address's path or query, a title, a
 * value, a cookie or a page's text. It is a FACT about a page. Whether it proves a sign-in is Accounts' call.
 */
export const PageNoticeSchema = z
  .strictObject({
    page: NoticePageSchema,
    lifetime: NoticeLifetimeSchema,
    identity: IdentityKeySchema,
    host: LoginDomainSchema,
    trail: z.array(LoginDomainSchema).min(1).max(MAX_NOTICE_TRAIL).readonly(),
    moved: z.boolean(),
    at: InstantSchema,
  })
  .refine(notice => noticePageIdentity(notice.page) === notice.identity && notice.trail.at(-1) === notice.host);
export type PageNotice = z.infer<typeof PageNoticeSchema>;
