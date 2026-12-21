import { z } from 'zod';
import { SealedNameSchema } from '../wire.ts';
import { oneLine } from './login-entries.ts';
import { type SshKeyRecord, type SshKeySummary, sshKeySummaryOf } from './ssh-keys.ts';

/**
 * KINDS OF ACCOUNT AND THE FIELDS THAT COME WITH THEM (W3-1; https://ferretry-secrets.pages.dev/accounts/ "Kinds of
 * account" and "Every field of an account"). Pure schemas and projections: nothing here reads a store.
 *
 * - Five kinds first. An account that was written before kinds existed has NO `kind` on disk and reads as a login; the
 *   one-time upgrade ({@link upgradedKind}) writes it down. an SSH key (W3-3b: `ssh-keys.ts`) is the sixth; the passkey note comes later; cards, identities and
 *   banks are not planned.
 * - A value that is sealed rests in the Vault under a sealed name and NEVER crosses the owner's list: the summaries
 *   below say that a sealed value exists, never what it is. A PLAIN extra field's value is the owner's own text, shown
 *   to the owner and never in a ferret's hint.
 */

const ACCOUNT_KINDS = ['login', 'api-key', 'authenticator', 'recovery-codes', 'secure-note', 'ssh-key'] as const;
export const AccountKindSchema = z.enum(ACCOUNT_KINDS);
export type AccountKind = z.infer<typeof AccountKindSchema>;

/** What an account with no `kind` on disk is. */
export const DEFAULT_ACCOUNT_KIND: AccountKind = 'login';

export const MAX_EXTRA_FIELDS = 16;
export const MAX_RECOVERY_CODES = 24;
const EXTRA_LABEL_MAX_LENGTH = 40;
const EXTRA_VALUE_MAX_LENGTH = 1_024;
const NOTE_MAX_LENGTH = 4_000;

const ExtraFieldIdSchema = z.string().regex(/^xf_[0-9a-f]{8}$/u, 'an extra field id is xf_ and 8 hex digits');

/** An extra field as it rests: a plain `value`, or the `seal` that holds it. Exactly one. */
export const ExtraFieldRecordSchema = z
  .strictObject({
    id: ExtraFieldIdSchema,
    label: oneLine(EXTRA_LABEL_MAX_LENGTH),
    value: z.string().min(1).max(EXTRA_VALUE_MAX_LENGTH).optional(),
    seal: SealedNameSchema.optional(),
  })
  .refine(field => (field.value === undefined) !== (field.seal === undefined), 'a field is plain or sealed, not both');
export type ExtraFieldRecord = z.infer<typeof ExtraFieldRecordSchema>;

/** One recovery code as it rests: its seal, and when it was typed (crossed off for good). */
export const RecoveryCodeRecordSchema = z.strictObject({
  seal: SealedNameSchema,
  usedAt: z.string().min(1).optional(),
});
export type RecoveryCodeRecord = z.infer<typeof RecoveryCodeRecordSchema>;

/** A note as it rests: plain `text`, or the `seal` that holds it when the owner marked it private. Exactly one. */
export const NoteRecordSchema = z
  .strictObject({
    text: z.string().min(1).max(NOTE_MAX_LENGTH).optional(),
    seal: SealedNameSchema.optional(),
  })
  .refine(note => (note.text === undefined) !== (note.seal === undefined), 'a note is plain or sealed, not both');
export type NoteRecord = z.infer<typeof NoteRecordSchema>;

// ── The owner's view: whether a sealed value exists, never what it is ─────────────────────────────

export const ExtraFieldSummarySchema = z.strictObject({
  id: ExtraFieldIdSchema,
  label: oneLine(EXTRA_LABEL_MAX_LENGTH),
  sealed: z.boolean(),
  /** A PLAIN field's text, named `text` so no owner-wire field is called value. Absent for a sealed one, always. */
  text: z.string().optional(),
});
export type ExtraFieldSummary = z.infer<typeof ExtraFieldSummarySchema>;

export const RecoveryCodesSummarySchema = z.strictObject({
  total: z.number().int().min(1),
  left: z.number().int().min(0),
});
export type RecoveryCodesSummary = z.infer<typeof RecoveryCodesSummarySchema>;

export const NoteSummarySchema = z.strictObject({ sealed: z.boolean(), text: z.string().optional() });
export type NoteSummary = z.infer<typeof NoteSummarySchema>;

/**
 * The keys of an account summary that are the OWNER'S view of how an account is kept, not what a reader of saved logins (the
 * Vault, through its own strict copy of the shape) needs. The hook that lists saved accounts for the Vault leaves them behind; a test fails when the
 * Vault's copy and this summary drift apart without a key being named here.
 */
export const OWNER_ONLY_SUMMARY_KEYS: readonly string[] = [
  'kind',
  'extras',
  'recoveryCodes',
  'note',
  'ssh',
  'history',
  'tags',
  'favourite',
  'archived',
];

/** The owner's view of the kind-specific parts of an account. The one projection: nothing else can leak in. */
export function kindPartsOf(account: {
  readonly kind?: AccountKind | undefined;
  readonly extras?: readonly ExtraFieldRecord[] | undefined;
  readonly recoveryCodes?: readonly RecoveryCodeRecord[] | undefined;
  readonly note?: NoteRecord | undefined;
  readonly ssh?: SshKeyRecord | undefined;
}): {
  readonly kind: AccountKind;
  readonly extras?: readonly ExtraFieldSummary[];
  readonly recoveryCodes?: RecoveryCodesSummary;
  readonly note?: NoteSummary;
  readonly ssh?: SshKeySummary;
} {
  const codes = account.recoveryCodes ?? [];
  return {
    kind: account.kind ?? DEFAULT_ACCOUNT_KIND,
    ...(account.extras === undefined || account.extras.length === 0
      ? {}
      : {
          extras: account.extras.map(field => ({
            id: field.id,
            label: field.label,
            sealed: field.seal !== undefined,
            ...(field.value === undefined ? {} : { text: field.value }),
          })),
        }),
    ...(codes.length === 0
      ? {}
      : { recoveryCodes: { total: codes.length, left: codes.filter(code => code.usedAt === undefined).length } }),
    ...(account.note === undefined
      ? {}
      : {
          note: {
            sealed: account.note.seal !== undefined,
            ...(account.note.text === undefined ? {} : { text: account.note.text }),
          },
        }),
    ...(account.ssh === undefined ? {} : { ssh: sshKeySummaryOf(account.ssh) as SshKeySummary }),
  };
}

// ── The owner's writes (part of `PUT /v1/accounts/:id`) ──────────────────────────────────────────

/**
 * One extra field in a write. The list REPLACES the account's fields. With an `id` and no `value` the field keeps what
 * it holds (and may be relabelled); a new field, or one with a new `value`, says whether it is `sealed`.
 */
export const ExtraFieldInputSchema = z
  .strictObject({
    id: ExtraFieldIdSchema.optional(),
    label: oneLine(EXTRA_LABEL_MAX_LENGTH),
    value: z.string().min(1).max(EXTRA_VALUE_MAX_LENGTH).optional(),
    sealed: z.boolean(),
  })
  .refine(field => field.id !== undefined || field.value !== undefined, 'a new field needs a value');

/** A recovery code in a write: one line, as the service printed it. */
export const RecoveryCodeValueSchema = oneLine(64).pipe(z.string().min(4));

/** A note in a write. A private note is sealed. */
export const NoteInputSchema = z.strictObject({
  text: z.string().trim().min(1).max(NOTE_MAX_LENGTH),
  private: z.boolean(),
});

/**
 * The kind an account that has none written down becomes at the one-time upgrade: an API key when it holds a secret and
 * nothing else (no username, no 2FA key, no sign-in), otherwise a login. Nothing is dropped either way.
 */
export function upgradedKind(account: {
  readonly kind?: AccountKind | undefined;
  readonly username?: string | undefined;
  readonly seals: { readonly password?: string | undefined };
  readonly factors?: readonly unknown[] | undefined;
  readonly hasSignIns: boolean;
}): AccountKind {
  if (account.kind !== undefined) return account.kind;
  const holdsOnlyAToken =
    account.seals.password !== undefined &&
    account.username === undefined &&
    (account.factors ?? []).length === 0 &&
    !account.hasSignIns;
  return holdsOnlyAToken ? 'api-key' : 'login';
}
