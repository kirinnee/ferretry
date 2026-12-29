/**
 * Connecting with a CLASSIC personal access token instead of the device flow (P14).
 *
 * WHY. An organisation's "OAuth app access restrictions" block Ferretry's OAuth app until an org owner approves it, and
 * a person at a company cannot. A classic token is not subject to that restriction (only to SAML single sign-on and an
 * org's own "restrict classic tokens" policy). It is the "my org blocks apps" path; the device flow stays the default.
 *
 * NOTHING HERE HOLDS A TOKEN. These are the words, the address, the scope rules and the request shapes; the typed value
 * is sent once, sealed in the SAME store as a device-flow token, and never returned by any route.
 */
import { z } from 'zod';
import { GITHUB_SCOPES } from './config.ts';
import { GitAccountIdSchema, GitLoginSchema, unnamedFields } from './wire.ts';

/**
 * The scopes the new-token link ticks. `admin:*` for the two key scopes because GitHub only lets a token DELETE a key it
 * registered with the `admin` scope (the daemon deletes a project's key when the project goes). Nothing else is asked.
 */
export const GITHUB_TOKEN_SCOPES = [
  'repo',
  'read:org',
  'admin:public_key',
  'admin:ssh_signing_key',
  'read:user',
  'user:email',
] as const;

/** GitHub's own page for making a classic token, with the name and the scopes filled in. */
export const GITHUB_NEW_TOKEN_URL = `https://github.com/settings/tokens/new?${new URLSearchParams({
  description: 'Ferretry',
  scopes: GITHUB_TOKEN_SCOPES.join(','),
}).toString()}`;

/** Where a person deletes a classic token. Ferretry cannot: a token has no revoke call it may make. */
export const GITHUB_TOKENS_URL = 'https://github.com/settings/tokens';

/** What a larger scope also grants (GitHub's own hierarchy). A scope not named here grants only itself. */
const GRANTS: Readonly<Record<string, readonly string[]>> = {
  repo: ['repo:status', 'repo_deployment', 'public_repo', 'repo:invite', 'security_events'],
  user: ['read:user', 'user:email', 'user:follow'],
  'admin:org': ['write:org', 'read:org'],
  'write:org': ['read:org'],
  'admin:public_key': ['write:public_key', 'read:public_key'],
  'write:public_key': ['read:public_key'],
  'admin:ssh_signing_key': ['write:ssh_signing_key', 'read:ssh_signing_key'],
  'write:ssh_signing_key': ['read:ssh_signing_key'],
};

/** Whether a token that carries `granted` may do what `needed` allows. */
const covers = (granted: readonly string[], needed: string): boolean =>
  granted.some(scope => scope === needed || (GRANTS[scope] ?? []).includes(needed));

/**
 * Which of the scopes the device flow asks are missing from what the token really carries (`X-OAuth-Scopes`). The same
 * list as the device flow, so a token connects an account to exactly what a sign-in would have.
 */
export const missingGithubScopes = (granted: readonly string[]): readonly string[] =>
  GITHUB_SCOPES.filter(needed => !covers(granted, needed));

/** `X-OAuth-Scopes` is a comma-separated list; an empty header means a token with no scope. */
export const parseGrantedScopes = (header: string): readonly string[] =>
  header
    .split(',')
    .map(scope => scope.trim())
    .filter(scope => scope !== '');

/**
 * A sentence refusing a typed value that is not a classic token, or `undefined` when its shape fits. Classic tokens are
 * `ghp_` + letters and digits, or (made before 2021) 40 hex characters. GitHub tells the others by their prefix.
 */
export function refuseTokenKind(typed: string): string | undefined {
  if (typed.startsWith('github_pat_'))
    return 'That is a fine-grained token. Ferretry needs a classic one: it can act as you across your organisations. Make one with the link below.';
  if (/^gh[ousr]_/u.test(typed))
    return 'That is an app or sign-in token, not a personal access token. Make a classic one with the link below.';
  if (!/^(?:ghp_[A-Za-z0-9]{20,255}|[0-9a-f]{40})$/u.test(typed))
    return 'That does not look like a classic personal access token. It starts with ghp_. Make one with the link below.';
  return undefined;
}

/** The sentence for a token that lacks scopes: names each missing one. */
export const missingScopesWords = (missing: readonly string[]): string =>
  `That token cannot do everything Ferretry needs. It is missing: ${missing.join(', ')}. Make a new one with the link below, with those ticked.`;

/**
 * `POST /v1/git-accounts/:provider/token`. The token is typed into a password field and sent ONCE; this is the only
 * schema in the plugin that names one, and it is a REQUEST (no answer carries it). `replace` says the person chose to
 * replace an account that is already connected.
 */
export const GitTokenRequestSchema = z.strictObject(
  {
    token: z.string().min(1).max(512),
    replace: z.boolean().default(false),
    /** The one login this connect is for (a project step needs one account). A token for someone else is refused and nothing is stored. */
    expectedLogin: GitLoginSchema.optional(),
  },
  unnamedFields,
);
export type GitTokenRequest = z.infer<typeof GitTokenRequestSchema>;

/** What a token connect answers: who was connected, with which scopes, and whether it replaced an account. */
export const GitTokenConnectedSchema = z.strictObject({
  accountId: GitAccountIdSchema,
  login: z.string().min(1).max(100),
  scopes: z.array(z.string().min(1).max(64)).max(64),
  replaced: z.boolean(),
});
export type GitTokenConnected = z.infer<typeof GitTokenConnectedSchema>;

/**
 * What an account that connected with a token says when it is disconnected or has stopped working. Ferretry holds no
 * call that revokes a token, so the person deletes it on GitHub too.
 */
export const TOKEN_DISCONNECT_WORDS =
  'Ferretry forgot the token on this machine. GitHub still has it: delete the token there too.';
/** The quiet line on an account's row about its key's end (only where it is known). */
export const KEY_RENEWS_WORDS = 'Stays connected: Ferretry renews the key by itself.';
export const KEY_NO_END_WORDS = 'This key has no end date.';
export const TOKEN_REJECTED_WORDS = 'Token expired or revoked. Add a new one.';
export const SIGN_IN_REJECTED_WORDS = 'GitHub no longer accepts this sign-in. Connect the account again.';

/** One line for an org that insists on single sign-on: the token must be authorised for it on GitHub. */
export const TOKEN_SAML_WORDS =
  'Your organisation uses single sign-on? On GitHub, open the token and press Configure SSO, then Authorize next to the organisation.';
