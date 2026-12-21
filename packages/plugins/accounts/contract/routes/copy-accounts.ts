import { z } from 'zod';
import {
  AccountKindSchema,
  MAX_EXTRA_FIELDS,
  MAX_RECOVERY_CODES,
  NoteInputSchema,
  RecoveryCodeValueSchema,
} from './account-kinds.ts';
import { AccountIdSchema } from './account-ids.ts';
import { TagsInputSchema } from './account-organise.ts';
import { MAX_FACTORS_PER_ACCOUNT, MAX_SIGN_INS_PER_ACCOUNT, PlaceSchema, PushAppSchema } from './accounts.ts';
import {
  LOGIN_LABEL_MAX_LENGTH,
  LOGIN_USERNAME_MAX_LENGTH,
  LoginPasswordSchema,
  MAX_LOGIN_ENTRIES,
  oneLine,
  TotpParametersSchema,
  TWO_FACTOR_LABEL_MAX_LENGTH,
} from './login-entries.ts';

/**
 * COPYING ACCOUNTS TO ANOTHER MACHINE (W4-4b; https://ferretry-secrets.pages.dev/accounts/ "Copy to another machine"). This is the
 * PLAINTEXT of the accounts part of a secret copy: it exists in the source's Accounts holder, inside the sealed bundle, and in
 * the target's one-time open, and nowhere else. The Vault carries it as opaque ciphertext (`secrets.clone-parts`).
 *
 * WHAT TRAVELS: label, kind, username, password, where it signs in (sites and match width), extra fields, recovery codes not yet
 * crossed off, the note, tags and favourite, and the 2FA keys' labels and facts. A 2FA SEED travels only when its own tick was on.
 * WHAT NEVER DOES: the account switch (it arrives Ask first), a sign-in's recipe and learned form pins (learned again here), the
 * way a sign-in goes (a provider link names an account by a key this machine does not have), observed facts, the password
 * history and the use log, "keep apart" links, and which browser profile a sign-in lives in.
 */
export const COPY_ACCOUNTS_PART_VERSION = 1 as const;

const FactorLabel = oneLine(TWO_FACTOR_LABEL_MAX_LENGTH);

/** A 2FA key as it travels. A `seed` is present only when the seeds tick was on and Ferretry held one. */
const CopiedFactorSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('totp'),
    label: FactorLabel,
    issuer: oneLine(80).optional(),
    accountName: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional(),
    seed: z.strictObject({ value: z.string().min(16).max(256), params: TotpParametersSchema }).optional(),
  }),
  z.strictObject({
    kind: z.literal('sms'),
    label: FactorLabel,
    endsWith: z
      .string()
      .regex(/^[0-9]{2,4}$/u)
      .optional(),
  }),
  z.strictObject({ kind: z.literal('email'), label: FactorLabel, to: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional() }),
  z.strictObject({ kind: z.literal('push'), label: FactorLabel, app: PushAppSchema.optional() }),
  z.strictObject({ kind: z.literal('security-key'), label: FactorLabel }),
]);
export type CopiedFactor = z.infer<typeof CopiedFactorSchema>;

/** An extra field as it travels: its value (plain or sealed here, so the target seals it the same way) and whether it is sealed. */
const CopiedExtraSchema = z.strictObject({
  label: oneLine(40),
  value: z.string().min(1).max(1_024),
  sealed: z.boolean(),
});

const CopiedAccountSchema = z.strictObject({
  /** The handle it has on the source; the target keeps it when free and says which it used when not. */
  id: AccountIdSchema,
  label: oneLine(LOGIN_LABEL_MAX_LENGTH),
  kind: AccountKindSchema,
  username: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional(),
  password: LoginPasswordSchema.optional(),
  favourite: z.literal(true).optional(),
  tags: TagsInputSchema.optional(),
  /** Where it signs in, as places only: nothing about how, and no recipe. */
  places: z.array(PlaceSchema).max(MAX_SIGN_INS_PER_ACCOUNT),
  extras: z.array(CopiedExtraSchema).max(MAX_EXTRA_FIELDS),
  /** The codes NOT yet crossed off: crossing one off on one machine never crosses it off on the other. */
  recoveryCodes: z.array(RecoveryCodeValueSchema).max(MAX_RECOVERY_CODES),
  note: NoteInputSchema.optional(),
  factors: z.array(CopiedFactorSchema).max(MAX_FACTORS_PER_ACCOUNT),
});
export type CopiedAccount = z.infer<typeof CopiedAccountSchema>;

export const CopiedAccountsPartSchema = z.strictObject({
  v: z.literal(COPY_ACCOUNTS_PART_VERSION),
  /** Whether the seeds tick was on: the target checks it against what the bundle's header said. */
  seeds: z.boolean(),
  accounts: z.array(CopiedAccountSchema).min(1).max(MAX_LOGIN_ENTRIES),
});
export type CopiedAccountsPart = z.infer<typeof CopiedAccountsPartSchema>;
