/**
 * GIT ACCOUNTS, SHOWN IN ACCOUNTS (W4-5): one list of everything Ferretry signs in with. A connected GitHub account is
 * drawn beside the saved sign-ins as a read-only item: its token ("connected, scopes …"), its project SSH keys (public
 * line and fingerprint) and its signing key. Git accounts keeps the token and the keys where they are sealed today
 * (`state/git-accounts/tokens.json`, `keys.json`); Accounts is shown PUBLIC FACTS only, through this hook, and holds
 * nothing of them.
 *
 * Accounts OFFERS the hook and Git accounts is the one plugin that takes it (`takers`), the same way the Vault offers
 * `input.saved` and Accounts answers it. NOTHING HERE CAN CARRY A TOKEN OR A PRIVATE KEY: every object is strict, the
 * field names are fixed, and every text refuses what a token or a private key looks like.
 */
import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The one key `accounts.git-view` is provided under. */
export const GIT_VIEW_KEY = 'git' as const;

/** What a GitHub credential or a private key looks like; no public fact is ever one. */
const SECRET_SHAPE =
  /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|AGE-SECRET-KEY-|\bBEGIN PGP PRIVATE)/u;

/** A short public text (a name, a login, a host, a project name) that is never a secret's shape. */
const publicText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(text => !SECRET_SHAPE.test(text), 'a public fact is never a token or a private key');

const Fingerprint = z.string().regex(/^(?:SHA256:[A-Za-z0-9+/]{43}|[A-F0-9]{40})$/u);

/** One OpenSSH public line (`ssh-ed25519 AAAA…`): the public half only. */
const PublicKeyLine = z
  .string()
  .max(2048)
  .regex(/^(?:ssh-[a-z0-9]+|ecdsa-sha2-nistp\d+|sk-[a-z0-9@.-]+) [A-Za-z0-9+/]+={0,2}(?: [^\r\n]{0,200})?$/u)
  .refine(text => !SECRET_SHAPE.test(text));

/** A key Ferretry made for one project on this account. */
export const GitViewProjectKeySchema = z.strictObject({
  projectId: z.uuid(),
  projectName: publicText(200),
  publicKey: PublicKeyLine,
  fingerprint: Fingerprint,
  /** `registered`: every registration the key needs is on the account at the host; `incomplete`: being repaired. */
  state: z.enum(['registered', 'incomplete']),
});
export type GitViewProjectKey = z.infer<typeof GitViewProjectKeySchema>;

/** The account's own signing key, when it signs with an OpenPGP key. Absent: each project's SSH key signs. */
export const GitViewSigningSchema = z.strictObject({
  kind: z.enum(['gpg', 'ssh']),
  fingerprint: Fingerprint.optional(),
});

/** One connected Git account, as public facts. `token` is whether one is held and what it may do; never the token. */
export const GitViewAccountSchema = z.strictObject({
  id: z.string().regex(/^[a-z]{2,20}-[A-Za-z0-9_]{1,20}$/u),
  provider: z.enum(['github']),
  host: z.string().regex(/^[a-z0-9.-]{3,253}$/u),
  login: publicText(100),
  name: publicText(200).optional(),
  connectedAt: z.iso.datetime(),
  connectedBy: z.enum(['device', 'token']).optional(),
  /** GitHub no longer accepts the credential: the person reconnects. */
  needsReconnect: z.literal(true).optional(),
  token: z.strictObject({ held: z.literal(true), scopes: z.array(publicText(64)).max(32) }),
  signing: GitViewSigningSchema.optional(),
  projectKeys: z.array(GitViewProjectKeySchema).max(256),
});
export type GitViewAccount = z.infer<typeof GitViewAccountSchema>;

/** `GET /v1/accounts/git-accounts`: `available: false` when Git accounts is off (no list is then a claim of "none"). */
export const GitAccountsViewSchema = z.strictObject({
  available: z.boolean(),
  accounts: z.array(GitViewAccountSchema).max(64),
});
export type GitAccountsView = z.infer<typeof GitAccountsViewSchema>;

/** What Git accounts answers: the facts above as `unknown`, parsed by Accounts at its own boundary. */
export interface GitAccountsViewProvider {
  view(): Promise<unknown>;
}

/** Offered by Accounts; provided by Git accounts and nobody else. Read-only: no member changes anything. */
export const AccountsGitView = defineHook('accounts.git-view', {
  mode: 'provide',
  key: z.literal(GIT_VIEW_KEY),
  value: z.custom<GitAccountsViewProvider>(
    value =>
      typeof value === 'object' && value !== null && typeof (value as GitAccountsViewProvider).view === 'function',
  ),
  takers: ['git-accounts'],
});
