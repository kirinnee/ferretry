/**
 * The secret routes' wire shapes: the listing, the put body, what a delete answers, and copying a secret to another
 * machine. Copied field for field from today's `protocol/src/lib/secrets.ts` (listing, put, removed) and
 * `protocol/src/lib/secret-clone.ts` (copying a secret to another machine), and held in the CONTRACT so the daemon,
 * the app and `fy` halves import one definition.
 *
 * NOTHING HERE CARRIES A SECRET VALUE A CALLER CAN READ. A value travels IN on {@link PutSecretBodySchema} and never
 * back; a copy's values travel only inside a bundle's ciphertext, which only the target daemon opens.
 */

import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { SecretLimitsViewSchema } from './limits.ts';
import { SecretTargetSchema } from './secret-scopes.ts';
import {
  MAX_SECRET_NAME_LENGTH,
  MAX_SECRETS_PER_DAEMON,
  SecretNameSchema,
  SecretSummarySchema,
  SecretValueSchema,
} from './secrets.ts';

// ─── listing ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The listing's own version field; a wire shape, not a stored format. */
export const SECRET_SCHEMA_VERSION = 1 as const;

/** One configured `${secret:NAME}` reference, with where it is and whether the store holds it. */
export const SecretReferenceViewSchema = z
  .object({
    name: SecretNameSchema,
    /** Human-readable origin, e.g. `config/daemon.json → agentEnvironment.API_BASE`. */
    origin: z.string().min(1),
    /** False when no secret of this name exists; the launch that reads it will refuse. */
    resolved: z.boolean(),
  })
  .strict();
export type SecretReferenceView = z.infer<typeof SecretReferenceViewSchema>;

/** `damaged` is NOT an empty list: it is its own state, so a surface never invites recreating everything. */
export const SecretStoreHealthSchema = z.enum(['ready', 'damaged']);
export type SecretStoreHealth = z.infer<typeof SecretStoreHealthSchema>;

/** One secret in the listing: its summary, and `everyTerminal: true` when the owner marked it "In every terminal" (absent otherwise). */
export const SecretListEntrySchema = SecretSummarySchema.extend({
  everyTerminal: z.literal(true).optional(),
  /** Present with `everyTerminal` when the mark is not in effect: the secret has (or may have) limits, so the open skips it. */
  everyTerminalPaused: z.literal(true).optional(),
});
export type SecretListEntry = z.infer<typeof SecretListEntrySchema>;

export const SecretListSchema = z
  .object({
    v: z.literal(SECRET_SCHEMA_VERSION),
    health: SecretStoreHealthSchema,
    /** Why the store is damaged, in terms an operator can act on. Present only when damaged. */
    diagnosis: z.string().min(1).optional(),
    /** Present when the "In every terminal" marks could not be read: the secrets are still listed, none shown as marked. */
    marksProblem: z.string().min(1).optional(),
    secrets: z.array(SecretListEntrySchema).max(MAX_SECRETS_PER_DAEMON).readonly(),
    references: z.array(SecretReferenceViewSchema).readonly(),
    /** Each secret's limits (docs/secrets.md › Per-secret limits). Absent from an older daemon: read as no limits. */
    limits: z.array(SecretLimitsViewSchema).readonly().optional(),
  })
  .strict();
export type SecretList = z.infer<typeof SecretListSchema>;

/** What a delete answers: the name, and a literal `true` (a 404 is how "there was none" is reported). */
export const RemovedSecretSchema = z.object({ name: SecretNameSchema, removed: z.literal(true) }).strict();
export type RemovedSecret = z.infer<typeof RemovedSecretSchema>;

/** `POST /v1/secrets`: creating a secret, or replacing one that exists (today's put request). */
export const PutSecretBodySchema = z
  .object({
    name: SecretNameSchema,
    value: SecretValueSchema,
    /** Which scope the value applies to; absent means the machine. Only the owner writes any of them. */
    target: SecretTargetSchema.optional(),
    /** File it only when the store holds none of that name: a held one is left as it is and answered 409 `secret_exists`. */
    onlyNew: z.literal(true).optional(),
  })
  .strict();
export type PutSecretBody = z.infer<typeof PutSecretBodySchema>;

// ─── copying to another machine ───────────────────────────────────────────────────────────────────────────────────

export const SECRET_CLONE_SCHEMA_VERSION = 2 as const;

/** Whose secrets a copy carries: the machine's own, never a project's or a ferret's. */
export const SECRET_COPY_SCOPE = 'machine' as const;

/** The target's half: opening an import, and completing one at `/:importId` (today's `SECRET_IMPORTS_PATH`). */
export const SECRET_IMPORTS_PATH = '/v1/secrets/imports' as const;

/** The source's half: sealing chosen secrets for one import, at `/:importId` (today's `SECRET_EXPORTS_PATH`). */
export const SECRET_EXPORTS_PATH = '/v1/secrets/exports' as const;

/** How long an opened import accepts a bundle. */
export const SECRET_IMPORT_TTL_SECONDS = 300;

/** Unpadded base64url, the one binary spelling these fields use. */
const Base64UrlSchema = z.string().regex(/^[A-Za-z0-9_-]+$/u, 'expected unpadded base64url');

/** `fy_daemon_` + base64url SHA-256 of the identity key's SPKI (spine D17). */
export const DaemonIdSchema = z.string().regex(/^fy_daemon_[A-Za-z0-9_-]{43}$/u, 'invalid daemon id');
export type DaemonId = z.infer<typeof DaemonIdSchema>;

/** `fy_secret_import_` and 22 base64url characters: 128 random bits, never a counter. */
export const SecretImportIdSchema = z
  .string()
  .regex(/^fy_secret_import_[A-Za-z0-9_-]{22}$/u, 'invalid secret import id');
export type SecretImportId = z.infer<typeof SecretImportIdSchema>;

/**
 * An MCP server's access token's name in the store (today's `isSignInSecretName`, `protocol/src/lib/mcp-oauth.ts`):
 * the one sign-in the vault holds, which a copy never carries.
 */
export function isSignInSecretName(name: string): boolean {
  return /^MCP_(?:[A-Z0-9_]+_)?[0-9A-F]{16}_ACCESS$/u.test(name);
}

/**
 * The name of a secret a copy MAY carry: a key a person stored, never a sign-in (owner decision 2026-10-20: "don't
 * copy sign-in, copy env var credentials only"). A BRAND, so a sign-in's name cannot reach a bundle by forgetting a
 * check: there is no other way to make one than to parse through here.
 */
export const CloneableSecretNameSchema = SecretNameSchema.refine(
  name => !isSignInSecretName(name),
  'a sign-in is not copied: sign in on the other machine instead',
).brand<'CloneableSecretName'>();
export type CloneableSecretName = z.infer<typeof CloneableSecretNameSchema>;

/** Which secrets to copy: names only, each once, at least one. */
export const SecretCloneNamesSchema = z
  .array(CloneableSecretNameSchema)
  .min(1)
  .max(MAX_SECRETS_PER_DAEMON)
  .refine(names => new Set(names).size === names.length, 'each secret is named once')
  .readonly();

/** None, or some: a copy of accounts alone names no secret. */
const SecretCloneNamesOrNoneSchema = z
  .array(CloneableSecretNameSchema)
  .max(MAX_SECRETS_PER_DAEMON)
  .refine(names => new Set(names).size === names.length, 'each secret is named once')
  .readonly();

/** An account's handle as a copy names it: the same words a secret's name allows (Accounts' own `AccountIdSchema`). */
/**
 * An account is named by its HANDLE. A Git account (`github-<login>`) is not one: its token and project keys are sealed where Git
 * accounts keeps them and are never copied, so it cannot be named here, and the sentence says so.
 */
export const CloneAccountIdSchema = z
  .string()
  .min(1)
  .max(MAX_SECRET_NAME_LENGTH)
  .regex(
    /^[A-Z][A-Z0-9_]*$/u,
    'an account is named by its handle (uppercase letters, digits and underscores); a Git account cannot be copied: its token and keys stay where they are sealed, and it is connected again on the other machine',
  );
export const MAX_CLONE_ACCOUNTS = 256;

/** Which accounts to copy, and whether their 2FA seeds go with them (a separate tick: a seed on two machines doubles where codes are made). */
export const SecretCloneAccountsAskSchema = z.strictObject({
  ids: z
    .array(CloneAccountIdSchema)
    .min(1)
    .max(MAX_CLONE_ACCOUNTS)
    .refine(ids => new Set(ids).size === ids.length, 'each account is named once')
    .readonly(),
  seeds: z.boolean(),
});
export type SecretCloneAccountsAsk = z.infer<typeof SecretCloneAccountsAskSchema>;

const hasSomething = (value: { names: readonly unknown[]; accounts?: unknown }): boolean =>
  value.names.length > 0 || value.accounts !== undefined;
const SOMETHING = 'a copy names at least one secret or one account';

/**
 * What a person asks the TARGET for: an import that takes THESE secrets from THAT machine. The target signs what it is
 * told here into the offer, so an offer is good for one source and one selection and for nothing else. A copy of
 * accounts alone names no secret, so the list may be empty; what the SOURCE then seals is the accounts part.
 */
export const SecretImportOpenRequestSchema = z.strictObject({
  sourceDaemonId: DaemonIdSchema,
  names: SecretCloneNamesOrNoneSchema,
});
export type SecretImportOpenRequest = z.infer<typeof SecretImportOpenRequestSchema>;

/** What the TARGET publishes about one import. Every field is public; the private half never leaves its memory. */
export const SecretImportOfferSchema = z.strictObject({
  v: z.literal(SECRET_CLONE_SCHEMA_VERSION),
  importId: SecretImportIdSchema,
  daemonId: DaemonIdSchema,
  /** The machine the secrets come FROM: no other machine may seal for this offer. */
  sourceDaemonId: DaemonIdSchema,
  scope: z.literal(SECRET_COPY_SCOPE),
  /** The exact names, in order, the offer is for: a different selection is a different offer. */
  names: SecretCloneNamesOrNoneSchema,
  /** The target's Ed25519 daemon identity, as SubjectPublicKeyInfo DER. */
  identityKey: Base64UrlSchema,
  /** The import's one-time X25519 public key, raw. */
  publicKey: Base64UrlSchema,
  expiresAt: InstantSchema,
  /** Ed25519 over EVERY field above, by `identityKey`. */
  signature: Base64UrlSchema,
});
export type SecretImportOffer = z.infer<typeof SecretImportOfferSchema>;

/** What a person asks the SOURCE for: these names, sealed to that offer. */
export const SecretExportRequestSchema = z
  .strictObject({
    offer: SecretImportOfferSchema,
    names: SecretCloneNamesOrNoneSchema,
    /** The accounts part, when the person ticked accounts. Names handles only; Accounts opens them, never this route. */
    accounts: SecretCloneAccountsAskSchema.optional(),
  })
  .refine(hasSomething, SOMETHING);
export type SecretExportRequest = z.infer<typeof SecretExportRequestSchema>;

/** The sealed values, as the browser carries them; every field but `ciphertext` and `nonce` is authenticated. */
export const SealedSecretBundleSchema = z
  .strictObject({
    v: z.literal(SECRET_CLONE_SCHEMA_VERSION),
    importId: SecretImportIdSchema,
    sourceDaemonId: DaemonIdSchema,
    targetDaemonId: DaemonIdSchema,
    expiresAt: InstantSchema,
    names: SecretCloneNamesOrNoneSchema,
    /** The accounts part: which handles and whether seeds (both authenticated by the bundle's header), and its own ciphertext. */
    accounts: SecretCloneAccountsAskSchema.extend({ nonce: Base64UrlSchema, ciphertext: Base64UrlSchema }).optional(),
    ephemeralKey: Base64UrlSchema,
    nonce: Base64UrlSchema,
    ciphertext: Base64UrlSchema,
  })
  .refine(hasSomething, SOMETHING);
export type SealedSecretBundle = z.infer<typeof SealedSecretBundleSchema>;

export const SecretExportResponseSchema = z.strictObject({
  bundle: SealedSecretBundleSchema,
  names: SecretCloneNamesOrNoneSchema,
  /** The handles sealed in the accounts part, when there was one. */
  accounts: z.array(CloneAccountIdSchema).max(MAX_CLONE_ACCOUNTS).readonly().optional(),
});
export type SecretExportResponse = z.infer<typeof SecretExportResponseSchema>;

/**
 * What filing the accounts part did, as Accounts reports it and this daemon relays it: handles and short reasons, never a value.
 * `imported` is new here (arriving Ask first); each `skipped` is an account this machine already holds at the same site and
 * username, left exactly as it was (`as` is the handle it is held under here).
 */
export const CloneAccountsFiledSchema = z.strictObject({
  imported: z.array(CloneAccountIdSchema).max(MAX_CLONE_ACCOUNTS).readonly(),
  skipped: z
    .array(z.strictObject({ id: CloneAccountIdSchema, as: CloneAccountIdSchema, why: z.literal('already-here') }))
    .max(MAX_CLONE_ACCOUNTS)
    .readonly(),
});
export type CloneAccountsFiled = z.infer<typeof CloneAccountsFiledSchema>;

/** Completing an import on the target: the bundle and nothing else (S150: other fields refused at parse). */
export const SecretImportCompleteRequestSchema = z.strictObject({ bundle: SealedSecretBundleSchema });
export type SecretImportCompleteRequest = z.infer<typeof SecretImportCompleteRequestSchema>;

/** What arrived: `imported` was new here and is filed; `kept` was already held and left exactly as it was. */
export const SecretImportResultSchema = z.strictObject({
  importId: SecretImportIdSchema,
  sourceDaemonId: DaemonIdSchema,
  imported: z.array(CloneableSecretNameSchema).max(MAX_SECRETS_PER_DAEMON).readonly(),
  filedAt: InstantSchema.optional(),
  kept: z.array(CloneableSecretNameSchema).max(MAX_SECRETS_PER_DAEMON).readonly(),
  /** What the accounts part did on this machine, when the bundle had one. */
  accounts: CloneAccountsFiledSchema.optional(),
});
export type SecretImportResult = z.infer<typeof SecretImportResultSchema>;

/** Why a clone step refused. Each is a different next step for the person. */
export const SECRET_CLONE_REFUSALS = [
  'identity_unavailable',
  'offer_invalid',
  'offer_expired',
  'same_machine',
  'import_unknown',
  'import_spent',
  'bundle_invalid',
  /** The accounts part was asked for and this machine's Accounts is off or missing. */
  'accounts_unavailable',
  /** Accounts said no to the part, in its own sentence (a handle that does not match, a part that does not read). */
  'accounts_refused',
  'unknown_account',
  /** The accounts were filed and the secrets then could not be: the import is spent and the answer says exactly what is and is not here. */
  'copy_incomplete',
] as const;
export const SecretCloneRefusalSchema = z.enum(SECRET_CLONE_REFUSALS);
export type SecretCloneRefusal = z.infer<typeof SecretCloneRefusalSchema>;

/**
 * WHAT A COPY THAT STOPPED PART-WAY LEFT BEHIND, as facts beside the sentence (`copy_incomplete`). Names only: no value, no
 * path, no disk error. The sentence stays for an API caller; a screen draws these as short lines. `accounts.skipped` is an
 * account the target already held (`as` is the handle it is held under). `secrets.notConfirmed` are the secrets whose state
 * could not be read back, and `accounts.notConfirmed` the accounts whose filing ended in an error that does not say whether
 * they landed.
 */
export const CopyIncompleteFactsSchema = z.strictObject({
  accounts: z.strictObject({
    filed: z.array(CloneAccountIdSchema).max(MAX_CLONE_ACCOUNTS).readonly(),
    notConfirmed: z.array(CloneAccountIdSchema).max(MAX_CLONE_ACCOUNTS).readonly(),
    skipped: z
      .array(z.strictObject({ id: CloneAccountIdSchema, as: CloneAccountIdSchema }))
      .max(MAX_CLONE_ACCOUNTS)
      .readonly(),
  }),
  secrets: z.strictObject({
    held: z.array(CloneableSecretNameSchema).max(MAX_SECRETS_PER_DAEMON).readonly(),
    notHeld: z.array(CloneableSecretNameSchema).max(MAX_SECRETS_PER_DAEMON).readonly(),
    notConfirmed: z.array(CloneableSecretNameSchema).max(MAX_SECRETS_PER_DAEMON).readonly(),
  }),
});
export type CopyIncompleteFacts = z.infer<typeof CopyIncompleteFactsSchema>;
