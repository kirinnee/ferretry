/**
 * The wire shapes of a connected Git account (plugin `git-accounts`).
 *
 * NOTHING HERE CAN CARRY A TOKEN. Every object is strict, and `NO_SECRET_FIELDS` names the words no field of an
 * account or a flow may use (the contract test reads every schema against it). The OAuth token lives in the
 * daemon half's sealed document and nowhere else; the device code GitHub issues is a bearer for the token too, so it
 * stays inside the daemon and only OUR flow id and the short user code cross the wire.
 */
import { GIT_PROVIDERS, type GitProvider } from '@ferretry/std';
import { z } from 'zod';

// ONE owner of the provider list: `@ferretry/std`, shared with Projects (neither contract may import the other).
export { GIT_PROVIDERS, type GitProvider };
export const GitProviderSchema = z.enum(GIT_PROVIDERS);

/** The host's own id for a user, as text (`15990242`): letters, digits and `_`, so it is safe in a file or socket name. */
export const GitHostUserIdSchema = z.string().regex(/^[A-Za-z0-9_]{1,20}$/u, 'a host user id is letters, digits and _');

/** `<provider>-<host user id>` (`github-15990242`): one connection per host user, re-connecting replaces the token. */
export const GitAccountIdSchema = z
  .string()
  .regex(/^[a-z]{2,20}-[A-Za-z0-9_]{1,20}$/u, 'a git account id is a provider, a hyphen and the host user id');
export type GitAccountId = z.infer<typeof GitAccountIdSchema>;

/** The account id for a host user. */
export const gitAccountIdOf = (provider: GitProvider, hostUserId: string): GitAccountId =>
  `${provider}-${hostUserId}` as GitAccountId;

/** The public half of an SSH key, as one OpenSSH line: `ssh-ed25519 AAAA…` (a comment may follow). */
export const SshPublicKeySchema = z
  .string()
  .max(2048)
  .regex(
    /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,2}(?: [^\r\n]{0,200})?$/u,
    'one OpenSSH public key line',
  );
/** `SHA256:` and 43 base64 characters, as `ssh-keygen -l` prints it. */
export const SshFingerprintSchema = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/u);

/** An OpenPGP fingerprint: 40 hexadecimal capitals (the long form GnuPG prints). */
export const OpenpgpFingerprintSchema = z
  .string()
  .regex(/^[A-F0-9]{40}$/u, 'an OpenPGP fingerprint is 40 hex capitals');

/**
 * A key on the account at GitHub. Public facts only: the private half of a key Ferretry made lives in the sealed
 * `keys.json` and never leaves the daemon.
 */
export const GitAccountKeySchema = z.strictObject({
  /** The host's id of the registered key (to delete it again). Absent for a key the person already had (never deleted by us). */
  hostKeyId: z
    .string()
    .regex(/^[0-9]{1,20}$/u)
    .optional(),
  title: z.string().min(1).max(200),
  /** The public key line, for `user.signingkey` and for the screen. */
  publicKey: SshPublicKeySchema.optional(),
  fingerprint: SshFingerprintSchema.optional(),
  /** Which kind of signing key this is. Absent means ssh (every record written before GPG existed). */
  format: z.enum(['ssh', 'gpg']).optional(),
  /** A GPG key's fingerprint (`format: gpg`): what `user.signingkey` names. Public. */
  openpgpFingerprint: OpenpgpFingerprintSchema.optional(),
  /** Durable removal intent: retries retain the remote id, but startup never reloads this signing key. */
  revoking: z.literal(true).optional(),
  /** An upload whose final account write failed; removal reconciles it by public fingerprint. */
  registrationPending: z.literal(true).optional(),
  /** `generated`: made here, private half sealed here. `imported`: the person handed Ferretry the private half (a GPG key), sealed here. */
  source: z.enum(['generated', 'imported']).optional(),
});
export type GitAccountKey = z.infer<typeof GitAccountKeySchema>;

/**
 * What an ACCOUNT holds: a GPG signing key, when the person chose one. SSH keys are not here: each project has its own
 * (`project-keys.ts`), made when the project gets this account and removed with the project.
 */
export const GitAccountKeysSchema = z.strictObject({
  signing: GitAccountKeySchema.optional(),
});
export type GitAccountKeys = z.infer<typeof GitAccountKeysSchema>;

/** How an account was connected: the OAuth device sign-in, or a classic personal access token typed in (P14). */
export const GitConnectedBySchema = z.enum(['device', 'token']);
export type GitConnectedBy = z.infer<typeof GitConnectedBySchema>;

/** What the daemon remembers about an account in the clear, and what every route answers. No secret, no digest. */
export const GitAccountSchema = z.strictObject({
  id: GitAccountIdSchema,
  provider: GitProviderSchema,
  /** The host this account signs in to (`github.com`); room for a self-hosted forge. */
  host: z.string().regex(/^[a-z0-9.-]{3,253}$/u, 'a host name'),
  /** The host's own user id, as text. Public (GitHub puts it in the noreply address `<id>+<login>@users.noreply.github.com`). */
  hostUserId: GitHostUserIdSchema,
  login: z.string().min(1).max(100),
  name: z.string().max(200).optional(),
  avatarUrl: z.url().max(500).optional(),
  scopes: z.array(z.string().min(1).max(64)).max(32),
  keys: GitAccountKeysSchema,
  /** How it was connected. Absent on an account made before this was recorded: that was always the sign-in. */
  connectedBy: GitConnectedBySchema.optional(),
  /** GitHub no longer accepts the credential (a 401): the person adds a new token or signs in again. Never stored; read live. */
  needsReconnect: z.literal(true).optional(),
  /** Since when GitHub has refused it, and whether the person was told. Cleared by a new sign-in or a good answer. */
  signedOut: z.strictObject({ at: z.iso.datetime(), told: z.boolean() }).optional(),
  createdAt: z.iso.datetime(),
});
export type GitAccount = z.infer<typeof GitAccountSchema>;
/**
 * What the list route answers: the stored account and, read live from the sealed entry and never stored, one word: `renewsItself`, set only
 * when Ferretry holds a renewal key that GitHub has not refused and that has not ended. (The stored account stays as it is: a new field there
 * is a change of the stored file's schema, which takes a format step.)
 */
export const GitAccountListedSchema = GitAccountSchema.extend({ renewsItself: z.literal(true).optional() });
export type GitAccountListed = z.infer<typeof GitAccountListedSchema>;
export const GitAccountListSchema = z.array(GitAccountListedSchema);

/** `state/git-accounts/accounts.json`. */
export const GitAccountsFileSchema = z.strictObject({
  format: z.literal(1),
  accounts: z.array(GitAccountSchema).max(64),
});
export type GitAccountsFile = z.infer<typeof GitAccountsFileSchema>;

// ─── the device flow ──────────────────────────────────────────────────────────────────────────────────────────────

export const GitFlowIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/u);

/** What a started flow shows the person: the code to type, where to type it, and when it stops working. */
export const GitDeviceFlowSchema = z.strictObject({
  flowId: GitFlowIdSchema,
  provider: GitProviderSchema,
  userCode: z.string().min(1).max(32),
  verificationUri: z.url().max(300),
  expiresAt: z.iso.datetime(),
  /** Seconds between polls the page may make. Polling faster is answered `pending` without asking GitHub. */
  interval: z.number().int().min(1).max(3600),
});
export type GitDeviceFlow = z.infer<typeof GitDeviceFlowSchema>;

/** A GitHub login as GitHub writes it: letters, digits and hyphens, 1 to 39. */
export const GitLoginSchema = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u, 'a GitHub login');

export const GitDeviceFlowStatusSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending'), interval: z.number().int().min(1).max(3600) }),
  z.strictObject({ status: z.literal('slow_down'), interval: z.number().int().min(1).max(3600) }),
  z.strictObject({ status: z.literal('done'), accountId: GitAccountIdSchema, login: z.string().min(1).max(100) }),
  z.strictObject({ status: z.literal('expired') }),
  z.strictObject({ status: z.literal('denied') }),
  /** The flow named the login it expected and GitHub approved someone else: nothing was stored (B5-19 S7). */
  z.strictObject({ status: z.literal('wrong_login'), expectedLogin: GitLoginSchema, signedInAs: GitLoginSchema }),
]);
export type GitDeviceFlowStatus = z.infer<typeof GitDeviceFlowStatusSchema>;

export const GitAccountRemovedSchema = z.strictObject({
  id: GitAccountIdSchema,
  removed: z.literal(true),
  /** Registered keys and webhooks that could not be taken off the account at GitHub (the person deletes them there). */
  keysLeftOnProvider: z.array(z.string().min(1).max(200)).max(64),
  /** Upload outcomes without a confirmed provider id: check identity and ownership, never advise deletion by title. */
  gpgUploadsToCheck: z.array(OpenpgpFingerprintSchema).max(8),
  /** Revoking an OAuth token needs the client secret, which Ferretry deliberately does not have. */
  revokeAt: z.url(),
  /** How the account was connected: a token has no revoke call, so the person deletes it on GitHub too. */
  connectedBy: GitConnectedBySchema.optional(),
});
export type GitAccountRemoved = z.infer<typeof GitAccountRemovedSchema>;

export const GIT_ACCOUNT_CODES = {
  clientIdUnset: 'client_id_unset',
  unknownProvider: 'unknown_provider',
  unknownFlow: 'unknown_flow',
  /** "Take back" could not be written down: the yes still stands. */
  leaveStands: 'gh_leave_stands',
  unknownAccount: 'unknown_account',
  tooManyFlows: 'too_many_flows',
  providerUnreachable: 'provider_unreachable',
  providerRefused: 'provider_refused',
  invalidRequest: 'invalid_request',
  keyRefused: 'key_refused',
  keyNotOnAccount: 'key_not_on_account',
  agentUnavailable: 'agent_unavailable',
  keyCleanupManual: 'key_cleanup_manual',
  /** The daemon's scratch folder sits where `git` cannot be fenced into it (a `:` in its parent's path). */
  scratchUnusable: 'scratch_unusable',
  unknownProposal: 'unknown_proposal',
  tooManyProposals: 'too_many_proposals',
  /** A typed token that is not a classic personal access token (fine-grained, an app token, or the wrong shape). */
  tokenWrongKind: 'token_wrong_kind',
  /** A classic token that lacks scopes Ferretry needs. */
  tokenMissingScopes: 'token_missing_scopes',
  /** GitHub does not accept the token (expired, revoked or mistyped). */
  tokenRejected: 'token_rejected',
  /** The account is already connected; the person must choose to replace it. */
  alreadyConnected: 'already_connected',
  /** The token is for another login than the step needs. */
  wrongLogin: 'wrong_login',
} as const;

/** Where a person ends an OAuth app's access to their account. Shown, never opened for them. */
export const GITHUB_REVOKE_URL = 'https://github.com/settings/applications';

/** The words no field of any wire shape here may be named by. A test reads every schema against it. */
export const NO_SECRET_FIELDS = /token|secret|password|private|deviceCode|device_code|accessToken|bearer|digest/iu;

// ─── keys (B3; SSH keys are per project since P7) ───────────────────────────────────────────────────────────────────────

/** The two registrations a key holds at the host: `auth` (push and pull over SSH) and `signing` (sign commits). */
export const GitKeyKindSchema = z.enum(['auth', 'signing']);
/** `ssh`: a project's own ed25519 key (`project-keys.ts`). `gpg`: an account's OpenPGP key held by an in-memory signer. */
export const GitKeyFormatSchema = z.enum(['ssh', 'gpg']);
export type GitKeyFormat = z.infer<typeof GitKeyFormatSchema>;
export const GitConnectRequestSchema = z.strictObject({
  signingFormat: GitKeyFormatSchema.default('ssh'),
  /** The login this sign-in is for (a project step needs one account). A different login is refused and nothing is stored. */
  expectedLogin: GitLoginSchema.optional(),
  /** P16: also ask to manage repository webhooks (`admin:repo_hook`), for instant PR and CI updates. A wider consent. */
  webhooks: z.boolean().optional(),
});
/** The most an armored secret key may be (a 4096-bit RSA key with a few subkeys is about 10 KiB). */
export const GPG_KEY_BLOCK_MAX = 24 * 1024;
export type GitKeyKind = z.infer<typeof GitKeyKindSchema>;

/** For a request that carries a secret: an unknown field is refused without its name, which may be the secret, mistyped. */
export const unnamedFields = {
  error: (issue: { readonly code?: string }) =>
    issue.code === 'unrecognized_keys' ? 'it has a field this call does not take' : undefined,
};

/**
 * `POST /v1/git-accounts/:id/keys`: an account's GPG signing key. With no `keyBlock` Ferretry makes the key; with one the
 * person hands Ferretry an armored secret key to keep. An SSH key is never asked for here: every project makes its own.
 */
export const GitKeyRequestSchema = z.strictObject(
  {
    purpose: z.literal('signing'),
    format: z.literal('gpg'),
    /**
     * An ASCII-armored OpenPGP secret key the person hands Ferretry to keep (sealed, never returned).
     * Absent, Ferretry makes the key. It needs no passphrase.
     */
    keyBlock: z
      .string()
      .max(GPG_KEY_BLOCK_MAX)
      .regex(/^\s*-----BEGIN PGP PRIVATE KEY BLOCK-----/u, 'an armored OpenPGP secret key')
      .optional(),
  },
  unnamedFields,
);
export type GitKeyRequest = z.infer<typeof GitKeyRequestSchema>;

/** What a GPG key request answers: the PUBLIC armored block (GitHub's own copy) and the fingerprint; never the secret key. */
export const GitGpgKeyResultSchema = z.strictObject({
  format: z.literal('gpg'),
  publicKey: z.string().max(GPG_KEY_BLOCK_MAX),
  fingerprint: OpenpgpFingerprintSchema,
  registered: z.array(z.literal('signing')).max(1),
  source: z.enum(['generated', 'imported']),
});
export type GitGpgKeyResult = z.infer<typeof GitGpgKeyResultSchema>;

/** Ferretry holds the private half of this key. */
export const keptHere = (key: GitAccountKey | undefined): boolean =>
  key !== undefined && (key.source === 'generated' || key.source === 'imported');
/** A signing key that is an OpenPGP one. */
export const isGpgKey = (key: GitAccountKey | undefined): boolean => key?.format === 'gpg';

export const GitKeyRemovedSchema = z.strictObject({
  id: GitAccountIdSchema,
  purpose: GitKeyKindSchema,
  removed: z.literal(true),
});
export type GitKeyRemoved = z.infer<typeof GitKeyRemovedSchema>;
