import { z } from 'zod';
import {
  type AccountId,
  AccountIdSchema,
  type AccountKey,
  AccountKeySchema,
  namesSignIn,
  type SignInId,
  SignInIdSchema,
  type TwoFactorId,
  TwoFactorIdSchema,
  type TwoFactorStageId,
  TwoFactorStageIdSchema,
} from './account-ids.ts';
import { AccountSwitchSchema, AccountSwitchesSchema } from '../wire.ts';
import { AgendaIdSchema, InstantSchema, PASSKEY_CHALLENGE_TTL_SECONDS, SecretStoreHealthSchema } from './foreign.ts';
import { type IdentityAnswer, IdentityAnswerSchema, IdentityKeySchema } from './identity-links.ts';
import {
  LOGIN_HINT_PASSKEYS_OFF,
  LOGIN_LABEL_MAX_LENGTH,
  LOGIN_MATCH_MAX,
  LOGIN_USERNAME_MAX_LENGTH,
  type LoginDomain,
  LoginDomainSchema,
  type LoginMatch,
  LoginMatchSchema,
  LoginMethodChangeSchema,
  LoginMethodKindSchema,
  LoginMethodSchema,
  LoginPasswordSchema,
  loginMethodIssues,
  loginMethodSentence,
  MAX_LOGIN_ENTRIES,
  MAX_SEEDS_PER_ACCOUNT,
  oneLine,
  SIGN_IN_PROJECT_MAX_LENGTH,
  type SignInChoiceReason,
  TotpParametersSchema,
  TWO_FACTOR_LABEL_MAX_LENGTH,
  webHostsOf,
} from './login-entries.ts';
import {
  LOGIN_OBSERVED_MAX,
  LOGIN_RECIPE_MAX_LENGTH,
  LOGIN_RECIPE_PROPOSALS_MAX,
  ferretObserved,
  LoginObservedHintSchema,
  LoginObservedSchema,
  LoginRecipeAuthorSchema,
  LoginRecipeProposalSchema,
  LoginRecipeProposeRequestSchema,
  LoginRecipeSchema,
  observedWords,
  RecipeHostsSchema,
  RecipeStepsSchema,
  RECIPE_FENCE_CLOSE,
  RECIPE_FENCE_OPEN,
  recipeReferences,
} from './login-recipes.ts';
import { sha256Hex } from './sha256.ts';
import {
  AccountKindSchema,
  DEFAULT_ACCOUNT_KIND,
  ExtraFieldInputSchema,
  ExtraFieldRecordSchema,
  ExtraFieldSummarySchema,
  MAX_EXTRA_FIELDS,
  MAX_RECOVERY_CODES,
  NoteInputSchema,
  NoteRecordSchema,
  NoteSummarySchema,
  RecoveryCodeRecordSchema,
  RecoveryCodesSummarySchema,
  RecoveryCodeValueSchema,
} from './account-kinds.ts';

/**
 * ACCOUNTS AND SIGN-INS: the saved login split in two (docs/input-requests.md, "Accounts and sign-ins").
 *
 * - An **account** is one identity: a label, a PLAIN username and its SECRET fields (a password, an opt-in 2FA
 *   seed), sealed exactly as a saved login's are. Its handle is today's saved login handle; its key is today's.
 * - A **sign-in** is how that account signs in at ONE place: a website (its login domains) or a terminal tool
 *   (`sudo@kirin-box`, `ssh@build.example.com`). It carries the method, the provider it goes via, the recipe and
 *   what the daemon observed there. Same site, two accounts: two sign-ins. Same account, two sites: two sign-ins.
 *
 * Nothing here is secret, and the same rule as every secret holds: a value travels IN on an owner's write and never
 * travels back. Every shape a client may read is listed in this file, and none has a field for a value.
 *
 * The shared pieces (methods, login domains, match keys, recipes, observed facts, TOTP parameters) are owned by
 * `login-entries.ts` and `login-recipes.ts` and imported here, never copied.
 */

export type { AccountId, AccountKey, SignInId, TwoFactorId, TwoFactorStageId };
export { AccountIdSchema, AccountKeySchema, namesSignIn, SignInIdSchema, TwoFactorIdSchema, TwoFactorStageIdSchema };

/** Most sign-ins one daemon keeps. */
export const MAX_SIGN_INS = 512;
/** Most sign-ins one account has. */
export const MAX_SIGN_INS_PER_ACCOUNT = 16;

// ── Place ────────────────────────────────────────────────────────────────────────────────────────

/** A key a target is matched on: a web host exactly as an origin names it, or `program@host` for a terminal. */
export type PlaceKey = LoginMatch;

/** A website. A page is matched on its login domains only; `match` says what it is FOR and never matches a page. */
const SitePlaceSchema = z
  .strictObject({
    kind: z.literal('site'),
    /** Where the sign-in happens: a page whose host is one of these EXACTLY is matched (a saved login's `domains`). */
    domains: z.array(LoginDomainSchema).max(LOGIN_MATCH_MAX).readonly(),
    /** What it is for (the site the work is on), web hosts only (a saved login's web `match`). Never matches a page. */
    match: z.array(LoginDomainSchema).max(LOGIN_MATCH_MAX).readonly(),
  })
  .refine(place => place.domains.length + place.match.length > 0, 'a site sign-in names at least one host');
export type SitePlace = z.infer<typeof SitePlaceSchema>;

/** The programs whose password is a REMOTE machine's, so their key names the destination. */
const REMOTE_TOOLS = ['ssh', 'scp', 'sftp'] as const;
const isRemoteTool = (tool: string): boolean => (REMOTE_TOOLS as readonly string[]).includes(tool);

/** A terminal tool: the program at the prompt, the machine it runs on and, for ssh, scp and sftp, where it goes. */
const TerminalPlaceSchema = z
  .strictObject({
    kind: z.literal('terminal'),
    tool: z.string().regex(/^[a-z0-9][a-z0-9._+-]{0,63}$/u, 'a program name, lowercase'),
    /** The machine's short host name (`kirin-box`): where the prompt runs. */
    host: LoginDomainSchema,
    /** ssh, scp and sftp only: the destination, because the password is the remote one. */
    dest: LoginDomainSchema.optional(),
  })
  .refine(place => place.dest === undefined || isRemoteTool(place.tool), {
    path: ['dest'],
    message: 'only ssh, scp and sftp have a destination',
  })
  // Without one, `host` would be read as the destination: this machine's password one tap away on an ssh to another
  // machine that happens to share its name.
  .refine(place => place.dest !== undefined || !isRemoteTool(place.tool), {
    path: ['dest'],
    message: 'ssh, scp and sftp name their destination',
  })
  .refine(place => LoginMatchSchema.safeParse(terminalKey(place)).success, {
    message: 'the program and host are too long to be a terminal key',
  });

export const PlaceSchema = z.discriminatedUnion('kind', [SitePlaceSchema, TerminalPlaceSchema]);
export type Place = z.infer<typeof PlaceSchema>;

function terminalKey(place: {
  readonly tool: string;
  readonly host: string;
  readonly dest?: string | undefined;
}): string {
  return `${place.tool}@${place.dest ?? place.host}`;
}

/**
 * The keys a target is MATCHED on, byte-identical to the daemon's target key (`targetMatchKey`): a page's host is
 * matched against a site's login domains, a terminal's `program@host` (`ssh@<destination>`) against the tool's key.
 */
export function placeKeys(place: Place): readonly PlaceKey[] {
  return place.kind === 'site' ? place.domains : [terminalKey(place)];
}

/** Every key a place NAMES: its match keys and, for a site, what it is for. What a hint lists and uniqueness is over. */
export function placeHosts(place: Place): readonly PlaceKey[] {
  return place.kind === 'site' ? [...new Set([...place.domains, ...place.match])] : placeKeys(place);
}

/** Whether a sign-in at `place` is the daemon's match for the target key `key`: EXACT, no parent, no look-alike. */
export function signInMatches(place: Place, key: string | undefined): boolean {
  return key !== undefined && placeKeys(place).includes(key);
}

/** "on github.com", "for vercel.com" (a site with no login domain of its own), "on sudo@kirin-box". */
export function placeWords(place: Place): string {
  if (place.kind === 'terminal') return `on ${terminalKey(place)}`;
  return place.domains.length > 0 ? `on ${place.domains.join(', ')}` : `for ${place.match.join(', ')}`;
}

// ── Records (the non-secret index, `state/login-entries.json`, `v: 2`) ──────────────────────────────

/** Where one secret field rests in the sealed document: the account's key, the field, a fresh suffix. */
export const SealedNameSchema = z.string().regex(/^L[0-9A-F]{24}_(?:PASSWORD|TOTP)_[0-9A-F]{8}$/u);

// ── 2FA keys ────────────────────────────────────────────────────────────────────────────────────

/**
 * THE KINDS OF SECOND FACTOR an account can have. An account is a username, a password and a list of these. Only a
 * `totp` key can hold a value (a sealed seed), and only when the owner saved one with a passkey: every other kind is
 * a name and a few plain facts, so a card can say where the code went ("Code sent to ••42").
 */
const TWO_FACTOR_KINDS = ['totp', 'sms', 'email', 'push', 'security-key'] as const;
const TwoFactorKindSchema = z.enum(TWO_FACTOR_KINDS);
export type TwoFactorKind = z.infer<typeof TwoFactorKindSchema>;

/** The kinds that end in a code someone types (or, for a `totp` key with a seed, the daemon makes). */
const CODE_FACTOR_KINDS = ['totp', 'sms', 'email'] as const satisfies readonly TwoFactorKind[];
export const isCodeFactor = (kind: TwoFactorKind): boolean => (CODE_FACTOR_KINDS as readonly string[]).includes(kind);

/** Most 2FA keys one account has. */
export const MAX_FACTORS_PER_ACCOUNT = 8;
// Most seeds one account keeps, and the longest key label: owned by login-entries.ts, where a code card's offers name
// a key by its label, and re-exported here beside the rest of the 2FA key model.
export { MAX_SEEDS_PER_ACCOUNT, TWO_FACTOR_LABEL_MAX_LENGTH };

/** The app a push goes to, when the owner said. */
export const PUSH_APPS = ['okta-verify', 'microsoft-authenticator', 'google', 'duo', 'other'] as const;
export const PushAppSchema = z.enum(PUSH_APPS);
export type PushApp = z.infer<typeof PushAppSchema>;

/** A key's label: the OWNER's words, one line. A card names a key by it, never by a ferret's text. */
const TwoFactorLabelSchema = oneLine(TWO_FACTOR_LABEL_MAX_LENGTH);

/** Who put a key there: the owner. Never a ferret. */
const TwoFactorAddedBySchema = z.enum(['owner']);

/** What every kind says, beside its kind. */
const factorShape = <Time extends z.ZodType<string>>(time: Time) => ({
  id: TwoFactorIdSchema,
  label: TwoFactorLabelSchema,
  addedAt: time,
  addedBy: TwoFactorAddedBySchema,
});

/** What a `totp` key says whether or not Ferretry holds its seed. Nothing here is secret. */
const totpShape = {
  kind: z.literal('totp'),
  /** How a code is made; present exactly when Ferretry holds the seed. */
  params: TotpParametersSchema.optional(),
  /** From the `otpauth://` label: kept for the mismatch warning and the screen. */
  issuer: oneLine(80).optional(),
  accountName: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional(),
};

/**
 * Whether a code Ferretry made went through, as the daemon saw it (the page moved on, or the same prompt came back).
 * Absent: never tried since it was added. It orders the offers; it grants nothing.
 */
const verifiedShape = <Time extends z.ZodType<string>>(time: Time) => z.strictObject({ worked: z.boolean(), at: time });

const smsShape = {
  kind: z.literal('sms'),
  /** The last 2 to 4 digits only, for "Code sent to ••42". Never a whole number. */
  endsWith: z
    .string()
    .regex(/^[0-9]{2,4}$/u)
    .optional(),
};
const emailShape = {
  kind: z.literal('email'),
  /** Where the code arrives, as the owner wrote it: an address or a masked one. Plain, not secret. */
  to: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional(),
};
const pushShape = { kind: z.literal('push'), app: PushAppSchema.optional() };
const securityKeyShape = { kind: z.literal('security-key') };

const SEED_EXACTLY_WITH_PARAMS = {
  path: ['params'],
  message: 'a 2FA key keeps its code parameters exactly when it keeps a seed',
};
const CHECKED_ONLY_WITH_SEED = {
  path: ['verified'],
  message: 'only a key whose codes Ferretry makes is checked by use',
};

/**
 * A TOTP key as it rests in the index. `seal` present: Ferretry makes the codes ("automatic"), and the sealed name is
 * where the seed rests in the sealed document. Absent: an authenticator only the owner holds; they type its codes.
 */
const TotpKeyRecordSchema = z
  .strictObject({
    ...factorShape(z.string().min(1)),
    ...totpShape,
    seal: SealedNameSchema.optional(),
    verified: verifiedShape(z.string().min(1)).optional(),
  })
  .refine(key => (key.seal === undefined) === (key.params === undefined), SEED_EXACTLY_WITH_PARAMS)
  .refine(key => key.verified === undefined || key.seal !== undefined, CHECKED_ONLY_WITH_SEED);

/** One 2FA key as it rests in the index, by kind. Only `totp` has a field that can name a value (its seal). */
export const TwoFactorKeyRecordSchema = z.discriminatedUnion('kind', [
  TotpKeyRecordSchema,
  z.strictObject({ ...factorShape(z.string().min(1)), ...smsShape }),
  z.strictObject({ ...factorShape(z.string().min(1)), ...emailShape }),
  z.strictObject({ ...factorShape(z.string().min(1)), ...pushShape }),
  z.strictObject({ ...factorShape(z.string().min(1)), ...securityKeyShape }),
]);
export type TwoFactorKeyRecord = z.infer<typeof TwoFactorKeyRecordSchema>;

/**
 * A 2FA key as the OWNER reads it: the record without its seal, and `automatic` (Ferretry holds the seed and makes
 * the codes). Never in a hint: a hint says a key's kind and label only ({@link TwoFactorKeyHintSchema}).
 */
export const TwoFactorKeySummarySchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      ...factorShape(InstantSchema),
      ...totpShape,
      automatic: z.boolean(),
      verified: verifiedShape(InstantSchema).optional(),
    })
    .refine(key => key.automatic === (key.params !== undefined), SEED_EXACTLY_WITH_PARAMS)
    .refine(key => key.verified === undefined || key.automatic, CHECKED_ONLY_WITH_SEED),
  z.strictObject({ ...factorShape(InstantSchema), ...smsShape, automatic: z.literal(false) }),
  z.strictObject({ ...factorShape(InstantSchema), ...emailShape, automatic: z.literal(false) }),
  z.strictObject({ ...factorShape(InstantSchema), ...pushShape, automatic: z.literal(false) }),
  z.strictObject({ ...factorShape(InstantSchema), ...securityKeyShape, automatic: z.literal(false) }),
]);
export type TwoFactorKeySummary = z.infer<typeof TwoFactorKeySummarySchema>;

/**
 * A 2FA key as a FERRET may know it: its id, kind and label, nothing else. A TOTP key reads the same whether Ferretry
 * holds its seed or the owner does, so a hint never says a seed exists.
 */
export const TwoFactorKeyHintSchema = z.strictObject({
  id: TwoFactorIdSchema,
  kind: TwoFactorKindSchema,
  label: TwoFactorLabelSchema,
});
type TwoFactorKeyHint = z.infer<typeof TwoFactorKeyHintSchema>;

/** A key as the owner reads it: its record without the seal. The one projection, so nothing else can leak in. */
export function twoFactorKeySummaryOf(key: TwoFactorKeyRecord): TwoFactorKeySummary {
  if (key.kind !== 'totp') return { ...key, automatic: false };
  const { seal, ...rest } = key;
  return { ...rest, automatic: seal !== undefined };
}

/** A key as a ferret may know it. */
const twoFactorKeyHintOf = (key: Pick<TwoFactorKeySummary, 'id' | 'kind' | 'label'>): TwoFactorKeyHint => ({
  id: key.id,
  kind: key.kind,
  label: key.label,
});

const VERIFIED_RANK = (key: TwoFactorKeySummary): number =>
  key.kind !== 'totp' || key.verified === undefined ? 1 : key.verified.worked ? 0 : 2;

/**
 * The keys whose codes Ferretry makes, in the order a code card offers them: one that worked first, then one never
 * tried, then one that did not; newest first within each. The first is the key a deliver without `factor` uses.
 */
export function automaticKeysInOfferOrder(keys: readonly TwoFactorKeySummary[]): readonly TwoFactorKeySummary[] {
  return keys
    .filter(key => key.automatic)
    .toSorted(
      (a, b) =>
        VERIFIED_RANK(a) - VERIFIED_RANK(b) ||
        Date.parse(b.addedAt) - Date.parse(a.addedAt) ||
        a.id.localeCompare(b.id),
    );
}

/** The domain separator an `add-2fa-key` passkey challenge is bound under. */
const ADD_TWO_FACTOR_KEY_DOMAIN = 'ferretry.add-2fa-key.v1';

/**
 * What an `add-2fa-key` passkey proof is bound to: `sha256("ferretry.add-2fa-key.v1\0" + account key + "\0" + stage)`.
 * The daemon stamps the challenge with it and the save takes only a proof stamped with its OWN account and stage, so
 * a proof for one save can never commit another, nor the same stage moved to another account.
 */
export const addTwoFactorKeySubject = (accountKey: AccountKey, stage: TwoFactorStageId): string =>
  sha256Hex(`${ADD_TWO_FACTOR_KEY_DOMAIN}\0${accountKey}\0${stage}`);

/** A label as uniqueness compares it: one account never has two keys a person would read as the same. */
const foldedLabel = (label: string): string => label.normalize('NFKC').toLowerCase();

/** An account as it rests in the index. Its handle is the index's key; `key` never changes. */
const AccountRecordSchema = z.strictObject({
  key: AccountKeySchema,
  label: z.string().min(1).max(LOGIN_LABEL_MAX_LENGTH),
  username: z.string().min(1).max(LOGIN_USERNAME_MAX_LENGTH).optional(),
  /** The password's commit point, exactly as a saved login's: absent, the account has no password. */
  seals: z.strictObject({ password: SealedNameSchema.optional() }),
  /**
   * The account's 2FA keys, in the owner's order. A seed's seal is the key's own commit point.
   */
  factors: z.array(TwoFactorKeyRecordSchema).max(MAX_FACTORS_PER_ACCOUNT).optional(),
  /** What the account is. Absent on an account written before kinds existed: it reads as a login until the upgrade writes it down. */
  kind: AccountKindSchema.optional(),
  /** The owner's own labelled fields, plain or sealed. */
  extras: z.array(ExtraFieldRecordSchema).max(MAX_EXTRA_FIELDS).optional(),
  /** A recovery-code list: one seal each, crossed off (`usedAt`) when typed and never typed again. */
  recoveryCodes: z.array(RecoveryCodeRecordSchema).max(MAX_RECOVERY_CODES).optional(),
  note: NoteRecordSchema.optional(),
  /** Accounts the owner said are NOT one account ("these look like one account" → "Keep apart"), by key. */
  apartFrom: z.array(AccountKeySchema).max(MAX_LOGIN_ENTRIES).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type AccountRecord = z.infer<typeof AccountRecordSchema>;

/**
 * EVERY SEALED NAME AN ACCOUNT POINTS AT: its password's and each 2FA key's seed. The one list a sweep of the sealed
 * document keeps and a masker opens: a sweep that missed the keys' seals would delete every saved seed.
 *
 * The daemon's `referenced()` (and anything else that asks "which seals are in use") MUST be built from this, never
 * from a walk of its own. A new field that holds a seal goes here AND in {@link accountIndexProblems}' `claim`; a
 * structural test in accounts.test.ts fails if either misses one.
 */
export function sealedNamesOf(
  account: Pick<AccountRecord, 'seals' | 'factors'> & Partial<Pick<AccountRecord, 'extras' | 'recoveryCodes' | 'note'>>,
): readonly string[] {
  return [
    ...(account.seals.password === undefined ? [] : [account.seals.password]),
    ...(account.extras ?? []).flatMap(field => (field.seal === undefined ? [] : [field.seal])),
    ...(account.recoveryCodes ?? []).map(code => code.seal),
    ...(account.note?.seal === undefined ? [] : [account.note.seal]),
    ...(account.factors ?? []).flatMap(key => (key.kind === 'totp' && key.seal !== undefined ? [key.seal] : [])),
  ];
}

/** A method as a sign-in stores it: the provider it goes via is an account's KEY, so a rename touches nothing. */
const LoginMethodRecordSchema = z
  .strictObject({
    kind: LoginMethodKindSchema,
    name: oneLine(40).optional(),
    viaKey: AccountKeySchema.optional(),
  })
  .superRefine((method, context) => {
    for (const issue of loginMethodIssues(method.kind, method.name, method.viaKey, 'viaKey'))
      context.addIssue({ code: 'custom', ...issue });
  });
export type LoginMethodRecord = z.infer<typeof LoginMethodRecordSchema>;

/** A sign-in as it rests in the index. Its id is the index's key and never changes. */
const SignInRecordSchema = z.strictObject({
  /** The account's immutable KEY, never its handle: a rename touches nothing here. */
  account: AccountKeySchema,
  place: PlaceSchema,
  /** How it signs in. Absent: a password. */
  method: LoginMethodRecordSchema.optional(),
  recipe: z.string().min(1).max(LOGIN_RECIPE_MAX_LENGTH).optional(),
  /** Bumped on every recipe change (owner edit, approval, auto-apply). Starts at 1. */
  recipeVersion: z.number().int().min(1).optional(),
  recipeBy: z.literal('ferret').optional(),
  autoApplyRecipe: z.literal(true).optional(),
  /** The exact origins the recipe's steps may run on, as the owner approved them. Absent: read off the place (recipe-hosts.ts). */
  recipeHosts: RecipeHostsSchema.optional(),
  /** The order the recipe's steps were seen in, as the owner approved it (W1-16). Names and kinds only. */
  recipeSteps: RecipeStepsSchema.optional(),
  /** What the daemon saw while typing this sign-in. Written only by the input service. */
  observed: z.array(LoginObservedSchema).max(LOGIN_OBSERVED_MAX).optional(),
  proposals: z.array(LoginRecipeProposalSchema).max(LOGIN_RECIPE_PROPOSALS_MAX).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type SignInRecord = z.infer<typeof SignInRecordSchema>;

type AccountIndexPath = readonly (string | number)[];

/** One way an index breaks the store's rules, where. */
export interface AccountIndexProblem {
  readonly path: AccountIndexPath;
  readonly message: string;
}

/** What each sealed field is called when a sentence says it is not its account's own. */
const CLAIMED_WORDS = {
  PASSWORD: 'password',
  TOTP: '2FA key',
  EXTRA: 'extra field',
  CODE: 'recovery code',
  NOTE: 'note',
} as const;

/**
 * THE STORE'S RULES, as problems: every sign-in's account exists; one account never has two sign-ins naming the same
 * key (so "this account's sign-in here" is one or none); `via` names another account that signs in on a site, and
 * following via links never comes back round; no two handles share a key; every seal (a password's, a 2FA key's) is
 * the account's own, for its own field, and named once in the whole index; a 2FA key's id is unique in the whole
 * index and its label within its account; at most {@link MAX_SEEDS_PER_ACCOUNT} seeds; and the limits. A write
 * checks them, and a read does through {@link AccountIndexDocumentSchema}, so a hand-edited file is damaged, never
 * half-trusted.
 */
export function accountIndexProblems(document: {
  readonly accounts: Readonly<Record<string, AccountRecord>>;
  readonly signIns: Readonly<Record<string, SignInRecord>>;
}): readonly AccountIndexProblem[] {
  const problems: AccountIndexProblem[] = [];
  const accounts = Object.entries(document.accounts);
  const signIns = Object.entries(document.signIns);
  if (accounts.length > MAX_LOGIN_ENTRIES)
    problems.push({ path: ['accounts'], message: `at most ${String(MAX_LOGIN_ENTRIES)} accounts` });
  if (signIns.length > MAX_SIGN_INS)
    problems.push({ path: ['signIns'], message: `at most ${String(MAX_SIGN_INS)} sign-ins` });

  const handleOfKey = new Map<string, string>();
  const sealOwner = new Map<string, string>();
  const factorOwner = new Map<string, string>();
  // A seal is the account's own, for its own field, and nobody else's: a hand-edit cannot point one account (or a
  // 2FA key) at another's secret, or a 2FA key at a password. Every field {@link sealedNamesOf} lists is claimed here.
  const claim = (
    seal: string,
    handle: string,
    key: string,
    field: 'PASSWORD' | 'TOTP' | 'EXTRA' | 'CODE' | 'NOTE',
    path: AccountIndexPath,
  ) => {
    if (!seal.startsWith(`${key}_${field}_`))
      problems.push({ path, message: `${handle}'s ${CLAIMED_WORDS[field]} is not its own seal` });
    const holder = sealOwner.get(seal);
    if (holder !== undefined) problems.push({ path, message: `${handle} and ${holder} share one seal` });
    else sealOwner.set(seal, handle);
  };
  for (const [handle, account] of accounts) {
    const other = handleOfKey.get(account.key);
    if (other !== undefined)
      problems.push({ path: ['accounts', handle, 'key'], message: `${handle} and ${other} share one key` });
    else handleOfKey.set(account.key, handle);
    if (account.seals.password !== undefined)
      claim(account.seals.password, handle, account.key, 'PASSWORD', ['accounts', handle, 'seals', 'password']);
    for (const [index, field] of (account.extras ?? []).entries())
      if (field.seal !== undefined)
        claim(field.seal, handle, account.key, 'EXTRA', ['accounts', handle, 'extras', index]);
    for (const [index, code] of (account.recoveryCodes ?? []).entries())
      claim(code.seal, handle, account.key, 'CODE', ['accounts', handle, 'recoveryCodes', index]);
    if (account.note?.seal !== undefined)
      claim(account.note.seal, handle, account.key, 'NOTE', ['accounts', handle, 'note']);
    const labels = new Set<string>();
    let seeds = 0;
    (account.factors ?? []).forEach((factor, index) => {
      const path = ['accounts', handle, 'factors', index] as const;
      // An id is unique across the WHOLE index: a plan line or a rule pins one, and it must name one key.
      const holder = factorOwner.get(factor.id);
      if (holder !== undefined)
        problems.push({ path: [...path, 'id'], message: `${handle} and ${holder} share the 2FA key id ${factor.id}` });
      else factorOwner.set(factor.id, handle);
      // A card names a key by its label, so one account never has two a person would read as the same.
      const label = foldedLabel(factor.label);
      if (labels.has(label))
        problems.push({ path: [...path, 'label'], message: `${handle} has two 2FA keys called ${factor.label}` });
      labels.add(label);
      if (factor.kind !== 'totp' || factor.seal === undefined) return;
      seeds += 1;
      claim(factor.seal, handle, account.key, 'TOTP', [...path, 'seal']);
    });
    if (seeds > MAX_SEEDS_PER_ACCOUNT)
      problems.push({
        path: ['accounts', handle, 'factors'],
        message: `an account keeps at most ${String(MAX_SEEDS_PER_ACCOUNT)} 2FA keys that make codes`,
      });
  }

  const perAccount = new Map<string, number>();
  const named = new Map<string, string>();
  const sites = new Set<string>();
  for (const [id, signIn] of signIns) {
    if (!handleOfKey.has(signIn.account)) {
      problems.push({ path: ['signIns', id, 'account'], message: `${id} belongs to no account` });
      continue;
    }
    if (signIn.place.kind === 'site') sites.add(signIn.account);
    // A recipe at rest keeps the rules a recipe is written under (no hidden characters, no fence markers).
    if (signIn.recipe !== undefined && !LoginRecipeSchema.safeParse(signIn.recipe).success)
      problems.push({ path: ['signIns', id, 'recipe'], message: `${id}'s recipe is not one a recipe may be` });
    const count = (perAccount.get(signIn.account) ?? 0) + 1;
    perAccount.set(signIn.account, count);
    if (count === MAX_SIGN_INS_PER_ACCOUNT + 1)
      problems.push({
        path: ['signIns', id],
        message: `an account has at most ${String(MAX_SIGN_INS_PER_ACCOUNT)} sign-ins`,
      });
    for (const host of placeHosts(signIn.place)) {
      const pair = `${signIn.account}\0${host}`;
      const first = named.get(pair);
      if (first !== undefined)
        problems.push({
          path: ['signIns', id, 'place'],
          message: `${handleOfKey.get(signIn.account) ?? signIn.account} already signs in at ${host} (${first})`,
        });
      else named.set(pair, id);
    }
  }

  const providers = new Map<string, Set<string>>();
  for (const [id, signIn] of signIns) {
    const via = signIn.method?.viaKey;
    if (via === undefined || !handleOfKey.has(signIn.account)) continue;
    if (via === signIn.account)
      problems.push({ path: ['signIns', id, 'method', 'viaKey'], message: `${id} cannot sign in via its own account` });
    else if (!handleOfKey.has(via))
      problems.push({
        path: ['signIns', id, 'method', 'viaKey'],
        message: `${id} signs in via an account that is gone`,
      });
    else if (!sites.has(via))
      problems.push({
        path: ['signIns', id, 'method', 'viaKey'],
        message: `${id} signs in via ${handleOfKey.get(via) ?? via}, which signs in on no site`,
      });
    else providers.set(signIn.account, (providers.get(signIn.account) ?? new Set()).add(via));
  }
  const loop = viaLoop(providers);
  if (loop !== undefined)
    problems.push({
      path: ['signIns'],
      message: `via links go round in a circle: ${loop.map(key => handleOfKey.get(key) ?? key).join(' → ')}`,
    });
  return problems;
}

/** A circle in the "signs in via" graph, as the keys round it (first repeated last), or `undefined`. */
function viaLoop(providers: ReadonlyMap<string, ReadonlySet<string>>): readonly string[] | undefined {
  const done = new Set<string>();
  const visit = (key: string, path: readonly string[]): readonly string[] | undefined => {
    const at = path.indexOf(key);
    if (at !== -1) return [...path.slice(at), key];
    if (done.has(key)) return undefined;
    for (const next of [...(providers.get(key) ?? [])].sort()) {
      const loop = visit(next, [...path, key]);
      if (loop !== undefined) return loop;
    }
    done.add(key);
    return undefined;
  };
  for (const key of [...providers.keys()].sort()) {
    const loop = visit(key, []);
    if (loop !== undefined) return loop;
  }
  return undefined;
}

/**
 * The non-secret index (`state/accounts/accounts.json`, format 1): accounts by handle, sign-ins by id. Every value is
 * sealed in the Vault under a sealed name; this file names the seal, never the value.
 */
export const AccountIndexDocumentSchema = z
  .strictObject({
    format: z.literal(1),
    accounts: z.record(AccountIdSchema, AccountRecordSchema),
    signIns: z.record(SignInIdSchema, SignInRecordSchema),
  })
  .superRefine((document, context) => {
    for (const problem of accountIndexProblems(document))
      context.addIssue({ code: 'custom', path: [...problem.path], message: problem.message });
  });
export type AccountIndexDocument = z.infer<typeof AccountIndexDocumentSchema>;

// ── Wire (the owner's view) ──────────────────────────────────────────────────────────────────────

/** An account named by another: its handle and its label, never what it holds. */
export const AccountRefSchema = z.strictObject({ id: AccountIdSchema, label: oneLine(LOGIN_LABEL_MAX_LENGTH) });
export type AccountRef = z.infer<typeof AccountRefSchema>;

/** The provider a sign-in goes via: its account and, when it has one on a site, that sign-in. */
const SignInViaSchema = z.strictObject({ account: AccountRefSchema, signIn: SignInIdSchema.optional() });

/** An account as the OWNER reads it. `fields` says which secret fields exist, never what they hold. */
export const AccountSummarySchema = z.strictObject({
  id: AccountIdSchema,
  label: oneLine(LOGIN_LABEL_MAX_LENGTH),
  username: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional(),
  /** OWNER VIEW ONLY: which secret fields exist. Never in a hint. A seed shows on its 2FA key (`automatic`). */
  fields: z.strictObject({ password: z.boolean() }),
  /** What the account is, and the kind-specific parts: a sealed value is only ever said to exist. */
  kind: AccountKindSchema.default(DEFAULT_ACCOUNT_KIND),
  extras: z.array(ExtraFieldSummarySchema).max(MAX_EXTRA_FIELDS).readonly().optional(),
  recoveryCodes: RecoveryCodesSummarySchema.optional(),
  note: NoteSummarySchema.optional(),
  /** The account's 2FA keys, in the owner's order: kind, label and plain facts, and whether Ferretry makes the codes. */
  factors: z.array(TwoFactorKeySummarySchema).max(MAX_FACTORS_PER_ACCOUNT).readonly(),
  signIns: z.array(SignInIdSchema).max(MAX_SIGN_INS_PER_ACCOUNT).readonly(),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});
export type AccountSummary = z.infer<typeof AccountSummarySchema>;

/**
 * THE ONE-FACTOR TEST (W1-19; owner ruling 17 Dec): whether this machine holds the account's password AND a code seed, so
 * a sign-in needs nothing else and whoever controls the machine has both factors. The card's red line shows exactly then.
 */
export const codesAreMadeHere = (account: Pick<AccountSummary, 'fields' | 'factors'>): boolean =>
  account.fields.password && account.factors.some(key => key.automatic);

/** A sign-in as the owner reads it. `method.via` is the provider account's handle. */
export const SignInSummarySchema = z.strictObject({
  id: SignInIdSchema,
  account: AccountIdSchema,
  place: PlaceSchema,
  method: LoginMethodSchema,
  via: SignInViaSchema.optional(),
  recipe: LoginRecipeSchema.optional(),
  recipeVersion: z.number().int().min(1).optional(),
  recipeBy: LoginRecipeAuthorSchema.optional(),
  autoApplyRecipe: z.boolean().optional(),
  /** The exact origins the recipe may run on: approved, or read off the place of a recipe that predates them. */
  recipeHosts: RecipeHostsSchema.optional(),
  /** No hosts can be told for this recipe: its steps stop until the owner binds it to hosts. Never widened to fit. */
  recipeNeedsApproval: z.literal(true).optional(),
  /** The order the recipe's steps were seen in, as the owner approved it (W1-16). */
  recipeSteps: RecipeStepsSchema.optional(),
  observed: z.array(LoginObservedSchema).max(LOGIN_OBSERVED_MAX).readonly().optional(),
  proposals: z.array(LoginRecipeProposalSchema).max(LOGIN_RECIPE_PROPOSALS_MAX).readonly().optional(),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});
export type SignInSummary = z.infer<typeof SignInSummarySchema>;

/** `GET /v1/accounts`. A damaged store says so; it is never an empty list. */
export const AccountListSchema = z.strictObject({
  v: z.literal(1),
  health: SecretStoreHealthSchema,
  diagnosis: z.string().min(1).optional(),
  accounts: z.array(AccountSummarySchema).max(MAX_LOGIN_ENTRIES).readonly(),
  signIns: z.array(SignInSummarySchema).max(MAX_SIGN_INS).readonly(),
});
export type AccountList = z.infer<typeof AccountListSchema>;

// ── Owner writes (`/v1/accounts*`) ─────────────────────────────────────────────────────────────

/**
 * `PUT /v1/accounts/:id`: create the account, or change the parts named. A field left out is kept; `null` removes it.
 * The password travels IN only. 2FA keys are not here: they have routes of their own, and a seed is saved only with a
 * passkey bound to that one save.
 */
export const PutAccountRequestSchema = z.strictObject({
  label: oneLine(LOGIN_LABEL_MAX_LENGTH).optional(),
  username: oneLine(LOGIN_USERNAME_MAX_LENGTH).nullable().optional(),
  password: LoginPasswordSchema.nullable().optional(),
  /** Changing the kind never touches what the account holds. */
  kind: AccountKindSchema.optional(),
  /** The list replaces the account's extra fields; `null` removes them all. */
  extras: z.array(ExtraFieldInputSchema).max(MAX_EXTRA_FIELDS).nullable().optional(),
  /** The list replaces ALL recovery codes (every one fresh, none crossed off); `null` removes them. Sealed on arrival. */
  recoveryCodes: z.array(RecoveryCodeValueSchema).min(1).max(MAX_RECOVERY_CODES).nullable().optional(),
  note: NoteInputSchema.nullable().optional(),
});
export type PutAccountRequest = z.infer<typeof PutAccountRequestSchema>;

/** `POST /v1/accounts/:id/rename`. Its sign-ins and sealed values follow; nothing is re-typed. */
export const RenameAccountRequestSchema = z.strictObject({ to: AccountIdSchema });

/** `DELETE /v1/accounts/:id`: its sign-ins go with it. A 404 is how "there was none" is reported. */
export const RemovedAccountSchema = z.strictObject({ id: AccountIdSchema, removed: z.literal(true) });
export type RemovedAccount = z.infer<typeof RemovedAccountSchema>;

/**
 * `POST /v1/accounts/:id/sign-ins`: one more place the account signs in. `method.via` is the provider ACCOUNT's
 * handle. A recipe holding any saved or vault value is refused.
 */
export const AddSignInRequestSchema = z.strictObject({
  place: PlaceSchema,
  method: LoginMethodChangeSchema.optional(),
  recipe: LoginRecipeSchema.optional(),
  autoApplyRecipe: z.boolean().optional(),
  /** The hosts the recipe is bound to; left out, the place's own. The owner's own write is their approval. */
  recipeHosts: RecipeHostsSchema.optional(),
});
export type AddSignInRequest = z.infer<typeof AddSignInRequestSchema>;

/** `PUT /v1/accounts/sign-ins/:si`: change the parts named; `recipe: null` removes the recipe. */
export const PutSignInRequestSchema = z.strictObject({
  place: PlaceSchema.optional(),
  method: LoginMethodChangeSchema.optional(),
  recipe: LoginRecipeSchema.nullable().optional(),
  autoApplyRecipe: z.boolean().optional(),
  /** Binds the recipe to exactly these hosts. The owner's own write is their approval. */
  recipeHosts: RecipeHostsSchema.optional(),
});
export type PutSignInRequest = z.infer<typeof PutSignInRequestSchema>;

/** `DELETE /v1/accounts/sign-ins/:si`. */
export const RemovedSignInSchema = z.strictObject({ id: SignInIdSchema, removed: z.literal(true) });
export type RemovedSignIn = z.infer<typeof RemovedSignInSchema>;

/** `POST /v1/accounts/:id/merge` and `…/apart`: the OTHER account. Merge keeps `:id` and folds `from` into it. */
export const AccountPairRequestSchema = z.strictObject({ from: AccountIdSchema });

/**
 * `GET /v1/accounts/look-alike` (owner only): groups of accounts with the same username AND the same password, which
 * may be one account. HANDLES ONLY: never a username, never a password, never which one matched. Computed on demand
 * and never stored, because "these two share a password" is derived from secrets.
 */
export const AccountLookAlikeSchema = z.strictObject({
  v: z.literal(1),
  groups: z.array(z.array(AccountIdSchema).min(2).max(MAX_LOGIN_ENTRIES).readonly()).max(MAX_LOGIN_ENTRIES).readonly(),
});
export type AccountLookAlike = z.infer<typeof AccountLookAlikeSchema>;

// ── 2FA keys (`/v1/accounts/:id/factors*`, owner only) ────────────────────────────────────────

/**
 * `POST /v1/accounts/:id/factors`: a 2FA key with NO value — an SMS number's last digits, where an email code goes, a
 * push app, a security key, or a TOTP authenticator only the owner holds. A seed is never added here: it is staged and
 * saved with a passkey bound to that one save ({@link StageTwoFactorSeedRequestSchema}), so this body has no field
 * that could carry one.
 */
export const AddTwoFactorKeyRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    label: TwoFactorLabelSchema,
    kind: z.literal('totp'),
    issuer: totpShape.issuer,
    accountName: totpShape.accountName,
  }),
  z.strictObject({ label: TwoFactorLabelSchema, ...smsShape }),
  z.strictObject({ label: TwoFactorLabelSchema, ...emailShape }),
  z.strictObject({ label: TwoFactorLabelSchema, ...pushShape }),
  z.strictObject({ label: TwoFactorLabelSchema, ...securityKeyShape }),
]);
export type AddTwoFactorKeyRequest = z.infer<typeof AddTwoFactorKeyRequestSchema>;

/**
 * `PATCH /v1/accounts/:id/factors/:tf`: a new label, or the plain facts of its kind (`null` removes one). Never its
 * kind, never its seed: a key that should make codes is staged afresh.
 */
export const PatchTwoFactorKeyRequestSchema = z.strictObject({
  label: TwoFactorLabelSchema.optional(),
  endsWith: smsShape.endsWith.unwrap().nullable().optional(),
  to: emailShape.to.unwrap().nullable().optional(),
  app: PushAppSchema.nullable().optional(),
});
export type PatchTwoFactorKeyRequest = z.infer<typeof PatchTwoFactorKeyRequestSchema>;

/** `DELETE /v1/accounts/:id/factors/:tf`: never needs a passkey (it narrows), and its seed is swept with it. */
export const RemovedTwoFactorKeySchema = z.strictObject({
  account: AccountIdSchema,
  factor: TwoFactorIdSchema,
  removed: z.literal(true),
});
export type RemovedTwoFactorKey = z.infer<typeof RemovedTwoFactorKeySchema>;

/** How long a staged seed waits for its passkey: one passkey challenge's life. */
export const TWO_FACTOR_STAGE_TTL_SECONDS = PASSKEY_CHALLENGE_TTL_SECONDS;
/** Most seeds one daemon holds staged at once, so nobody can fill its memory by staging. */
export const MAX_LIVE_TWO_FACTOR_STAGES = 4;

/**
 * `POST /v1/accounts/:id/factors/seed`: STAGE a TOTP seed, step one of two. `padded` is the pasted base32 key or
 * `otpauth://totp/…` link, padded as every card value is (`padInputValue`), so its length says nothing. The daemon
 * parses it again (`parseTotpInput`), seals it into MEMORY only, and answers what it read — never the seed. Nothing is
 * saved until the commit, which takes a passkey proved for this one stage.
 *
 * `totpAcknowledged` is the warning tick ({@link LOGIN_TOTP_WARNING}); `mismatchAcknowledged` the second tick, "save it
 * here anyway", without which a key that says it is for another account is refused. `request` is the input card the
 * owner set this up from: the stage is refused unless `:id` is the account the daemon matched for that card.
 */
export const StageTwoFactorSeedRequestSchema = z
  .strictObject({
    padded: z.string().min(1).max(4_096),
    label: TwoFactorLabelSchema.optional(),
    totpAcknowledged: z.literal(true),
    mismatchAcknowledged: z.boolean().optional(),
    request: z
      .string()
      .regex(/^[0-9a-f]{32}$/u)
      .optional(),
    /**
     * With `request`: press Enter after the daemon types the first code into that card ("use it now"), as the card's own
     * Send would. Absent: what the card defaults to.
     */
    submit: z.boolean().optional(),
  })
  .refine(body => body.submit === undefined || body.request !== undefined, {
    path: ['submit'],
    message: 'submit is for the item a seed is set up from: send it with request',
  });
export type StageTwoFactorSeedRequest = z.infer<typeof StageTwoFactorSeedRequestSchema>;

/** What a pasted key says it is for, where it differs from the account (the amber box), with its words. */
const TwoFactorMismatchSchema = z.strictObject({
  issuer: totpShape.issuer,
  accountName: totpShape.accountName,
  words: z.string().min(1).max(512),
});

/** The stage's answer: what the daemon read of the key, never the key. */
export const TwoFactorSeedStagedSchema = z.strictObject({
  stage: TwoFactorStageIdSchema,
  account: AccountIdSchema,
  label: TwoFactorLabelSchema,
  expiresAt: InstantSchema,
  parsed: z.strictObject({
    params: TotpParametersSchema,
    issuer: totpShape.issuer,
    accountName: totpShape.accountName,
  }),
  mismatch: TwoFactorMismatchSchema.optional(),
});
export type TwoFactorSeedStaged = z.infer<typeof TwoFactorSeedStagedSchema>;

/**
 * `GET /v1/accounts/:id/factors/seed/:stage`: where one staged save stands, for `fy` waiting on the owner's passkey.
 * `waiting` until it is saved (with the new key's id), dropped (Deny, or `DELETE`) or expired. Never the seed.
 */
export const TwoFactorSeedStageViewSchema = z.strictObject({
  stage: TwoFactorStageIdSchema,
  account: AccountIdSchema,
  label: TwoFactorLabelSchema,
  state: z.enum(['waiting', 'saved', 'dropped', 'expired']),
  expiresAt: InstantSchema,
  factor: TwoFactorIdSchema.optional(),
  agendaItemId: AgendaIdSchema.optional(),
  /**
   * Whether the key was staged with "save it here anyway": the card asks the owner for a second tick. Always sent;
   * a daemon from before it existed omits it, and the card then goes by the sentence the card's context carries.
   */
  mismatch: z.boolean().optional(),
  /**
   * What the pasted key says it is for (its `otpauth://` issuer and account name). Only here, on a route that reads
   * the accounts: the agenda card never carries it, because the account name is often the username and every ferret
   * reads agenda text. A daemon from before it existed puts it in the card's context instead.
   */
  issuer: totpShape.issuer,
  accountName: totpShape.accountName,
});
export type TwoFactorSeedStageView = z.infer<typeof TwoFactorSeedStageViewSchema>;

/**
 * `POST /v1/accounts/:id/factors/seed/:stage/commit`: the save. Takes a FRESH `add-2fa-key` passkey proof bound to
 * THIS stage (`addTwoFactorKeySubject`), from every caller, the machine itself included; nothing else stands in for one.
 */
export const TwoFactorSeedSavedSchema = z.strictObject({
  account: AccountIdSchema,
  factor: TwoFactorKeySummarySchema,
  /** Whether the key said it was for another account and was saved here anyway ("save it here anyway"). */
  mismatch: z.boolean(),
  /**
   * Set up from an input card (`request` on the stage): whether the daemon then typed the key's first code into that
   * card ("use it now"), under every check a "Use code from Ferretry" tap gets. Never the code.
   */
  typed: z.boolean().optional(),
});
export type TwoFactorSeedSaved = z.infer<typeof TwoFactorSeedSavedSchema>;

/**
 * `POST /v1/accounts/:id/factors/seed/:stage/confirm-in-app`: a save staged at the machine (`fy account factor add
 * --totp`), put on the owner's agenda so they confirm it with a passkey in the app. `session` is the board the card
 * goes on; left out, the daemon picks the owner's own most recently active session, so the owner at their own shell needs
 * no `--session`. The card's words are the daemon's: which account, who asked, where and when.
 */
const AgendaSessionIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u, 'an agenda session id');
export const ConfirmTwoFactorSeedRequestSchema = z.strictObject({ session: AgendaSessionIdSchema.optional() });
export type ConfirmTwoFactorSeedRequest = z.infer<typeof ConfirmTwoFactorSeedRequestSchema>;

export const TwoFactorSeedConfirmingSchema = z.strictObject({
  stage: TwoFactorStageIdSchema,
  session: AgendaSessionIdSchema,
  agendaItemId: AgendaIdSchema,
});
export type TwoFactorSeedConfirming = z.infer<typeof TwoFactorSeedConfirmingSchema>;

/** The refusals a 2FA key route answers with, each a different next step for the person. */
export const TWO_FACTOR_ERROR_CODES = {
  /** The old seed path (`PUT /v1/secrets/logins/:id` with `totp`): it has no passkey, so it is closed. */
  needsPasskey: 'add_2fa_key_needs_passkey',
  /** No device has a passkey yet, so no seed can be saved. */
  passkeyRequired: 'passkey_required',
  /** The card the stage names was matched to another account (or is closed). */
  notThisCardsAccount: 'not_this_cards_account',
  /** The key says it is for another account, and "save it here anyway" was not ticked. */
  mismatch: 'factor_mismatch',
  /** The pasted text is not a key this daemon can make codes from. */
  notAKey: 'not_a_2fa_key',
  /** No such stage, or it expired, was saved or was dropped. */
  stageGone: 'stage_not_found',
  /** Too many seeds staged at once on this daemon. */
  tooManyStages: 'too_many_stages',
  /** No such 2FA key on this account. */
  unknownFactor: 'unknown_2fa_key',
} as const;

/** Where to add a 2FA key now that the old path is closed: the sentence the 403 says. */
export const ADD_TWO_FACTOR_KEY_WHERE =
  'saving a 2FA key needs a passkey now: add it from Settings › Accounts in the app, or run `fy account factor add <account> --totp` and confirm it there';

// ── `config/account-defaults.yaml`───────────────────────────────────────────────────────────────

const DefaultsMapSchema = z
  .record(LoginMatchSchema, AccountIdSchema)
  .refine(map => Object.keys(map).length <= MAX_LOGIN_ENTRIES, `at most ${String(MAX_LOGIN_ENTRIES)} lines`);

/**
 * WHICH ACCOUNT A SIGN-IN CARD OFFERS FIRST, as the owner wrote it. It orders buttons only: the owner's tap is still
 * the permission, and a line can only choose among the sign-ins the daemon matched ({@link chosenSignIn}). Each map
 * is key → account handle, the key a login domain, a site's `match` host or a `tool@host`.
 */
export const AccountDefaultsFileSchema = z.strictObject({
  /** Each account's ferret switch (W1-10): see {@link AccountSwitchesSchema}. Kept through every defaults edit. */
  switches: AccountSwitchesSchema.optional(),
  /** Machine-wide: the starred account per key. */
  sites: DefaultsMapSchema.optional(),
  /** Per board project, by its id or its exact name. */
  projects: z
    .record(
      z
        .string()
        .min(1)
        .max(SIGN_IN_PROJECT_MAX_LENGTH)
        .regex(/^\S(?:.*\S)?$/u),
      DefaultsMapSchema,
    )
    .optional(),
  /** For a session on the Unfiled board: by its working directory, absolute or `~/…`, the longest prefix wins. */
  folders: z
    .record(
      z
        .string()
        .min(1)
        .max(1_024)
        .regex(/^(?:~|~\/[^\p{Cc}]*|\/[^\p{Cc}]*)$/u, 'an absolute path or ~/…')
        .refine(line => !hasDotSegment(line), 'a folder path has no . or .. segment'),
      DefaultsMapSchema,
    )
    .optional(),
});
export type AccountDefaultsFile = z.infer<typeof AccountDefaultsFileSchema>;

// ── Reading and changing the lines ───────────────────────────────────────────────────────────────

/** Where a defaults line applies. `sites` is the whole machine; a project or folder line also names which one. */
const ACCOUNT_DEFAULT_SCOPES = ['sites', 'projects', 'folders'] as const;
export type AccountDefaultScope = (typeof ACCOUNT_DEFAULT_SCOPES)[number];

/** One line of the file: the account the card offers first for `key`, in a scope. */
export interface AccountDefaultLine {
  readonly scope: AccountDefaultScope;
  /** The project (id or name) or folder a line belongs to; absent for `sites`. */
  readonly within?: string;
  readonly key: string;
  readonly account: AccountId;
}

/** Every line of the file, in file order. */
export function accountDefaultLines(file: AccountDefaultsFile): readonly AccountDefaultLine[] {
  const lines: AccountDefaultLine[] = [];
  for (const [key, account] of Object.entries(file.sites ?? {})) lines.push({ scope: 'sites', key, account });
  for (const scope of ['projects', 'folders'] as const)
    for (const [within, map] of Object.entries(file[scope] ?? {}))
      for (const [key, account] of Object.entries(map)) lines.push({ scope, within, key, account });
  return lines;
}

/** A line's scope in words: "every session", "project ferretry", "folder ~/scratch". */
export function accountDefaultScopeWords(line: Pick<AccountDefaultLine, 'scope' | 'within'>): string {
  if (line.scope === 'sites') return 'every session on this machine';
  return `${line.scope === 'projects' ? 'project' : 'folder'} ${line.within ?? ''}`;
}

/** The file after exactly these lines, with no empty map left behind. `switches` is not a line: the caller carries it over. */
function fileOfLines(lines: readonly AccountDefaultLine[]): AccountDefaultsFile {
  const sites: Record<string, AccountId> = {};
  const projects: Record<string, Record<string, AccountId>> = {};
  const folders: Record<string, Record<string, AccountId>> = {};
  for (const line of lines) {
    if (line.scope === 'sites') sites[line.key] = line.account;
    else {
      const into = line.scope === 'projects' ? projects : folders;
      const within = line.within ?? '';
      const place = into[within] ?? {};
      place[line.key] = line.account;
      into[within] = place;
    }
  }
  return {
    ...(Object.keys(sites).length === 0 ? {} : { sites }),
    ...(Object.keys(projects).length === 0 ? {} : { projects }),
    ...(Object.keys(folders).length === 0 ? {} : { folders }),
  };
}

/** A line's address: what makes two lines the same line, whatever account they name. */
const lineAddress = (line: Pick<AccountDefaultLine, 'scope' | 'within' | 'key'>): string =>
  JSON.stringify([line.scope, line.within ?? null, line.key]);

/**
 * The file after the line at `at` names `account` — or, with `null`, after that line is removed. Every other line is
 * as it was.
 */
export function withAccountDefault(
  file: AccountDefaultsFile,
  at: Pick<AccountDefaultLine, 'scope' | 'within' | 'key'>,
  account: AccountId | null,
): AccountDefaultsFile {
  const address = lineAddress(at);
  const others = accountDefaultLines(file).filter(line => lineAddress(line) !== address);
  return withSwitchesOf(file, fileOfLines(account === null ? others : [...others, { ...at, account }]));
}

/** `edited` is a file rebuilt from the lines: it keeps the switches `file` held. */
const withSwitchesOf = (file: AccountDefaultsFile, edited: AccountDefaultsFile): AccountDefaultsFile =>
  file.switches === undefined ? edited : { ...edited, switches: file.switches };

/** What happened to an account that its defaults lines must follow. */
export type AccountDefaultsRepoint =
  /** A new handle: no line may name it yet (a stale one could not have been the owner's choice for THIS account). */
  | { readonly kind: 'fresh'; readonly handle: AccountId }
  | { readonly kind: 'rename'; readonly from: AccountId; readonly to: AccountId }
  | { readonly kind: 'remove'; readonly handle: AccountId }
  | { readonly kind: 'merge'; readonly keep: AccountId; readonly from: AccountId };

/**
 * The file after an account's handle changed hands, in order: a line naming a handle that is new is dropped (it is
 * left over from an account that is gone — a reused handle never inherits a default); a renamed account's lines follow
 * it; a removed account's lines go; a merged account's lines name the account that kept its sign-ins, unless the same
 * place already has a line of its own, which wins.
 */
export function repointAccountDefaults(
  file: AccountDefaultsFile,
  changes: readonly AccountDefaultsRepoint[],
): AccountDefaultsFile {
  let lines = accountDefaultLines(file);
  for (const change of changes) {
    switch (change.kind) {
      case 'fresh':
      case 'remove':
        lines = lines.filter(line => line.account !== change.handle);
        break;
      case 'rename':
        lines = lines.map(line => (line.account === change.from ? { ...line, account: change.to } : line));
        break;
      case 'merge': {
        const own = new Set(lines.filter(line => line.account === change.keep).map(lineAddress));
        lines = lines
          .filter(line => line.account !== change.from || !own.has(lineAddress(line)))
          .map(line => (line.account === change.from ? { ...line, account: change.keep } : line));
        break;
      }
    }
  }
  return withSwitchesOf(file, fileOfLines(lines));
}

/** `PUT /v1/accounts/defaults`: the owner writes ONE line, or removes it with `account: null`. */
export const PutAccountDefaultRequestSchema = z
  .strictObject({
    scope: z.enum(ACCOUNT_DEFAULT_SCOPES),
    /** The project (its id or exact name) or the folder; required for those scopes, refused for `sites`. */
    within: z.string().min(1).max(1_024).optional(),
    key: LoginMatchSchema,
    account: AccountIdSchema.nullable(),
  })
  .superRefine((request, context) => {
    if ((request.scope === 'sites') !== (request.within === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['within'],
        message: request.scope === 'sites' ? 'sites has no project or folder' : `${request.scope} needs within`,
      });
      return;
    }
    const line = request.account ?? ('A' as AccountId);
    const shaped = AccountDefaultsFileSchema.safeParse(
      fileOfLines([
        {
          scope: request.scope,
          key: request.key,
          account: line,
          ...(request.within === undefined ? {} : { within: request.within }),
        },
      ]),
    );
    if (!shaped.success)
      for (const issue of shaped.error.issues)
        context.addIssue({ code: 'custom', path: ['within'], message: issue.message });
  });
export type PutAccountDefaultRequest = z.infer<typeof PutAccountDefaultRequestSchema>;

/** What the owner route answers: the file's lines in effect after the write. */
export const PutAccountDefaultResultSchema = z.strictObject({ defaults: AccountDefaultsFileSchema });
export type PutAccountDefaultResult = z.infer<typeof PutAccountDefaultResultSchema>;

/** `PUT /v1/accounts/:id/switch`: the owner sets what ferrets may do with this account (W1-10). */
export const PutAccountSwitchRequestSchema = z.strictObject({ switch: AccountSwitchSchema });

/**
 * `POST /v1/accounts/:id/switch/stage` (W1-19): `codes` is the owner's choice, made at stage time, that the rule also types
 * the codes of the account's saved seed. It is part of the staged bytes the one passkey covers; absent reads as off.
 */
export const StageAccountSwitchRequestSchema = z.strictObject({ codes: z.boolean().optional() });

/** What both switch routes answer: every account's switch in effect (the upgrade reading included), by handle. */
export const AccountSwitchesViewSchema = z.strictObject({
  switches: AccountSwitchesSchema,
  /** The accounts whose Use automatically rule also makes the codes here (W1-19): read from the rule, never from a file. */
  codes: z.record(AccountIdSchema, z.literal(true)).optional(),
  /** An account whose Use automatically is paused reads Ask first and says why, in the daemon's words (W1-12). */
  paused: z.record(AccountIdSchema, z.string().max(200)).optional(),
});
export type AccountSwitchesView = z.infer<typeof AccountSwitchesViewSchema>;

// ── Which sign-in a card offers first ────────────────────────────────────────────────────────────

/** What {@link chosenSignIn} needs of a sign-in. */
export interface SignInCandidate {
  readonly id: SignInId;
  /** The account's HANDLE (what a defaults line and a hint name). */
  readonly account: AccountId;
  readonly place: Place;
}

/** Who is asking, and what the owner set: the inputs {@link chosenSignIn} orders by. */
export interface SignInChoiceContext {
  /** The ferret's `secretHint`: an account handle or a `si_…`. */
  readonly hint?: string | undefined;
  /** The calling session's board project. `nameIsUnique`: no other registered project has this name. */
  readonly project?: { readonly id: string; readonly name: string; readonly nameIsUnique: boolean } | undefined;
  /** The working directory of a session on the Unfiled board (absolute, real). Ignored when `project` is given. */
  readonly folder?: string | undefined;
  /** The home directory a `~/…` folder line expands against. */
  readonly home?: string | undefined;
  readonly defaults?: AccountDefaultsFile | undefined;
}

/** The sign-in a card offers first and why. `project` is the project a "Default for ferretry" names. */
export interface SignInChoice {
  readonly signIn: SignInId;
  readonly why: SignInChoiceReason;
  readonly project?: string;
}

/** The sign-ins the daemon matched to the target key: EXACT, as {@link signInMatches}. */
export function matchedSignIns<T extends SignInCandidate>(
  key: string | undefined,
  candidates: readonly T[],
): readonly T[] {
  return candidates.filter(candidate => signInMatches(candidate.place, key));
}

const lineOf = (map: Readonly<Record<string, string>> | undefined, key: string): string | undefined =>
  map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;

/** The one candidate of several, or `undefined` when there is none or more than one: never "the first". */
const onlyOne = <T>(found: readonly T[]): T | undefined => (found.length === 1 ? found[0] : undefined);

/**
 * The matched sign-in a defaults map names: the target key's line first, then a line for a site's `match` host. Each
 * chooses only when EXACTLY ONE matched sign-in qualifies (two lines naming two matched accounts choose neither), so
 * the answer never depends on the order the caller listed the sign-ins in.
 */
function pickedBy(
  map: Readonly<Record<string, string>> | undefined,
  key: string,
  matched: readonly SignInCandidate[],
): SignInCandidate | undefined {
  if (map === undefined) return undefined;
  const account = lineOf(map, key);
  const direct =
    account === undefined ? undefined : onlyOne(matched.filter(candidate => candidate.account === account));
  if (direct !== undefined) return direct;
  return onlyOne(
    matched.filter(
      candidate =>
        candidate.place.kind === 'site' && candidate.place.match.some(host => lineOf(map, host) === candidate.account),
    ),
  );
}

/** Whether a path has a `.` or `..` segment: it would name a folder other than the one it spells. */
const hasDotSegment = (path: string): boolean => path.split('/').some(segment => segment === '.' || segment === '..');

/** A folder line as a path to compare: `~` expanded, no trailing slash (but the root). `undefined`: it cannot be. */
function folderPath(line: string, home: string | undefined): string | undefined {
  const expanded =
    line === '~' || line.startsWith('~/') ? (home === undefined ? undefined : home + line.slice(1)) : line;
  if (expanded === undefined || !expanded.startsWith('/') || hasDotSegment(expanded)) return undefined;
  return expanded.replaceAll(/\/{2,}/gu, '/').replace(/(?<=.)\/$/u, '');
}

/** The folders map of the longest folder line `folder` is inside, on a path-segment boundary. */
function folderMap(context: SignInChoiceContext): Readonly<Record<string, string>> | undefined {
  const folder = context.folder === undefined ? undefined : folderPath(context.folder, undefined);
  if (folder === undefined || context.defaults?.folders === undefined) return undefined;
  let best: { readonly length: number; readonly map: Readonly<Record<string, string>> } | undefined;
  for (const [line, map] of Object.entries(context.defaults.folders)) {
    const path = folderPath(line, context.home);
    if (path === undefined) continue;
    const inside = path === '/' || folder === path || folder.startsWith(`${path}/`);
    if (inside && (best === undefined || path.length > best.length)) best = { length: path.length, map };
  }
  return best?.map;
}

/**
 * WHICH SIGN-IN A CARD OFFERS FIRST, decided ONLY among the sign-ins the daemon matched to the target key: the
 * ferret's hint, then the session's project default, then (an Unfiled session) its folder default, then the site
 * default, then the only matched sign-in. Two or more matched and nothing chosen: no primary, and the owner picks.
 *
 * Every rule can only pick from {@link matchedSignIns}: a hint, a project or a site line that names an account with
 * no sign-in matched here is ignored, never promoted, and nothing here types anything. A hint answer's `default`
 * and a card's `why` both come from this function, so they cannot disagree.
 */
export function chosenSignIn(
  key: string | undefined,
  candidates: readonly SignInCandidate[],
  context: SignInChoiceContext = {},
): SignInChoice | undefined {
  if (key === undefined) return undefined;
  const matched = matchedSignIns(key, candidates);
  if (matched.length === 0) return undefined;
  const hint = context.hint;
  const named =
    hint === undefined
      ? undefined
      : onlyOne(matched.filter(candidate => (namesSignIn(hint) ? candidate.id === hint : candidate.account === hint)));
  if (named !== undefined) return { signIn: named.id, why: 'ferret' };
  const defaults = context.defaults;
  const project = context.project;
  if (project !== undefined) {
    const byProject =
      pickedBy(lineOfProject(defaults, project.id), key, matched) ??
      (project.nameIsUnique ? pickedBy(lineOfProject(defaults, project.name), key, matched) : undefined);
    if (byProject !== undefined) return { signIn: byProject.id, why: 'project', project: project.name };
  } else {
    const byFolder = pickedBy(folderMap(context), key, matched);
    if (byFolder !== undefined) return { signIn: byFolder.id, why: 'folder' };
  }
  const bySite = pickedBy(defaults?.sites, key, matched);
  if (bySite !== undefined) return { signIn: bySite.id, why: 'site' };
  const [only] = matched;
  return matched.length === 1 && only !== undefined ? { signIn: only.id, why: 'only' } : undefined;
}

function lineOfProject(
  defaults: AccountDefaultsFile | undefined,
  project: string,
): Readonly<Record<string, string>> | undefined {
  const projects = defaults?.projects;
  return projects !== undefined && Object.hasOwn(projects, project) ? projects[project] : undefined;
}

/** The few words a card says under its primary: "Ferret chose this", "Default for ferretry", "Only account here". */
export function signInChoiceWords(choice: Pick<SignInChoice, 'why' | 'project'>, key: string): string {
  switch (choice.why) {
    case 'ferret':
      return 'Ferret chose this';
    case 'project':
      return `Default for ${choice.project ?? 'this project'}`;
    case 'folder':
      return 'Default for this folder';
    case 'site':
      return `Default for ${key}`;
    case 'only':
      return 'Only account here';
  }
}

/** What a card says when two or more accounts sign in here and nothing chose one. */
export const pickOneWords = (count: number): string => `Pick one: ${String(count)} accounts sign in here`;

// ── `account.hint` ──────────────────────────────────────────────────────────────────────────────

/** Why a hint's sign-in would be first on the calling session's card. Never `ferret`: a hint is asked before one. */
const AccountHintDefaultSchema = z.strictObject({
  by: z.enum(['project', 'folder', 'site', 'only']),
  project: oneLine(SIGN_IN_PROJECT_MAX_LENGTH).optional(),
});
type AccountHintDefault = z.infer<typeof AccountHintDefaultSchema>;

/**
 * WHAT A FERRET MAY LEARN ABOUT SIGNING IN TO A SITE (`account_hint`), one entry per sign-in: the account's label and
 * PLAIN username, the place, the method and the provider it goes via, the recipe, what the daemon observed, and why
 * it would be first, and the account's 2FA keys by kind and label. Never a password, a seed, a code, which secret
 * fields exist, the TOTP parameters (they say a seed exists), whether a 2FA key holds a seed, seal names, "keep
 * apart" pairs, whether a ferret's recipe would auto-apply, proposals or times.
 */
export const AccountHintSchema = z.strictObject({
  signIn: SignInIdSchema,
  account: AccountRefSchema,
  username: oneLine(LOGIN_USERNAME_MAX_LENGTH).optional(),
  role: z.enum(['site', 'provider']),
  place: PlaceSchema,
  method: LoginMethodSchema,
  via: SignInViaSchema.optional(),
  recipe: LoginRecipeSchema.optional(),
  recipeVersion: z.number().int().min(1).optional(),
  recipeBy: LoginRecipeAuthorSchema.optional(),
  /** What the daemon saw, as a ferret may read it: never the owner-tap count (`ferretObserved`). */
  observed: z.array(LoginObservedHintSchema).max(LOGIN_OBSERVED_MAX).readonly().optional(),
  /**
   * The account's 2FA keys by id, kind and label ONLY, so a ferret knows to expect a code or a push. Never whether
   * Ferretry holds a seed, the code parameters, whether one worked, where a code goes, or times. Absent: none.
   */
  factors: z.array(TwoFactorKeyHintSchema).min(1).max(MAX_FACTORS_PER_ACCOUNT).readonly().optional(),
  default: AccountHintDefaultSchema.optional(),
});
export type AccountHint = z.infer<typeof AccountHintSchema>;

/** `GET /v1/accounts/hint?site=`. `passkeys` is always off: say so wherever a hint is read. */
export const AccountHintListSchema = z.strictObject({
  v: z.literal(1),
  site: LoginMatchSchema,
  hints: z.array(AccountHintSchema).max(MAX_SIGN_INS).readonly(),
  /** Which browser identity holds this site's sign-in (W-124), or several: never a silent pick. Absent: none known. */
  identity: IdentityAnswerSchema.optional(),
  passkeys: z.literal('off'),
});
export type AccountHintList = z.infer<typeof AccountHintListSchema>;

/** A hint's `default` from the calling session's {@link chosenSignIn} (asked with no ferret hint). */
function accountHintDefault(choice: SignInChoice | undefined, signIn: SignInId): AccountHintDefault | undefined {
  if (choice === undefined || choice.signIn !== signIn || choice.why === 'ferret') return undefined;
  return { by: choice.why, ...(choice.project === undefined ? {} : { project: choice.project }) };
}

/** One sign-in as a hint: the non-secret projection, nothing else. */
function hintOf(
  signIn: SignInSummary,
  role: AccountHint['role'],
  account: AccountSummary,
  choice: SignInChoice | undefined,
): AccountHint {
  const preferred = accountHintDefault(choice, signIn.id);
  return {
    signIn: signIn.id,
    account: { id: account.id, label: account.label },
    ...(account.username === undefined ? {} : { username: account.username }),
    role,
    place: signIn.place,
    method: signIn.method,
    ...(signIn.via === undefined ? {} : { via: signIn.via }),
    ...(signIn.recipe === undefined ? {} : { recipe: signIn.recipe }),
    ...(signIn.recipe === undefined || signIn.recipeVersion === undefined
      ? {}
      : { recipeVersion: signIn.recipeVersion }),
    ...(signIn.recipe === undefined || signIn.recipeBy === undefined ? {} : { recipeBy: signIn.recipeBy }),
    ...(signIn.observed === undefined || signIn.observed.length === 0
      ? {}
      : { observed: ferretObserved(signIn.observed) }),
    ...(account.factors.length === 0 ? {} : { factors: account.factors.map(twoFactorKeyHintOf) }),
    ...(preferred === undefined ? {} : { default: preferred }),
  };
}

/**
 * The sign-ins for a site: those that name it EXACTLY (a login domain, what a site is for, or a terminal key), then
 * the provider ones they lead to — the via account's site sign-ins and every sign-in of an account a recipe names as
 * `[[ID]]`. Each is listed once, a site one before a provider one.
 *
 * `context` is the calling session's (its project, folder and the defaults file; a ferret hint is never read). The
 * `default` is {@link chosenSignIn} over EVERY sign-in, not only those whose account holds a field: a card's
 * choice is narrowed to the accounts that can fill it, and that narrowing would tell a ferret, through "only", which
 * accounts have no password.
 */
export function accountHintsFor(
  site: PlaceKey,
  list: Pick<AccountList, 'accounts' | 'signIns'>,
  context: Omit<SignInChoiceContext, 'hint'> = {},
): readonly AccountHint[] {
  const choice = chosenSignIn(site, list.signIns, { ...context, hint: undefined });
  const accounts = new Map(list.accounts.map(account => [account.id, account]));
  const forSite = list.signIns.filter(signIn => placeHosts(signIn.place).includes(site));
  const listed = new Set(forSite.map(signIn => signIn.id));
  const providers: SignInSummary[] = [];
  const add = (signIn: SignInSummary): void => {
    if (listed.has(signIn.id)) return;
    listed.add(signIn.id);
    providers.push(signIn);
  };
  for (const signIn of forSite) {
    const via = signIn.method.via;
    for (const other of list.signIns)
      if (via !== undefined && other.account === via && other.place.kind === 'site') add(other);
    for (const named of recipeReferences(signIn.recipe))
      for (const other of list.signIns) if (other.account === named) add(other);
  }
  const hints: AccountHint[] = [];
  for (const [signIn, role] of [
    ...forSite.map(signIn => [signIn, 'site'] as const),
    ...providers.map(signIn => [signIn, 'provider'] as const),
  ]) {
    const account = accounts.get(signIn.account);
    if (account !== undefined) hints.push(hintOf(signIn, role, account, choice));
  }
  return hints;
}

/** One hint as a line a ferret reads: who, which sign-in, how, where, why first, what was seen, and the recipe. */
export function accountHintLine(hint: AccountHint, site: string): string {
  const as = hint.username === undefined ? '' : ` as ${hint.username}`;
  const how =
    hint.method.kind === 'password'
      ? 'password'
      : `${loginMethodSentence(hint.method, hint.via?.account.label)}: click that button, then request input on the provider's page`;
  const first =
    hint.default === undefined
      ? ''
      : ` ${signInChoiceWords({ why: hint.default.by, ...(hint.default.project === undefined ? {} : { project: hint.default.project }) }, site)}.`;
  const seen =
    hint.observed === undefined || hint.observed.length === 0
      ? ''
      : ` Seen: ${hint.observed.map(observedWords).join('; ')}.`;
  const author =
    hint.recipeBy === 'ferret' ? "a ferret's unreviewed steps, NOT the owner's; follow with care" : "the owner's steps";
  const recipe =
    hint.recipe === undefined
      ? ''
      : ` Recipe (${author}), between the markers:\n${RECIPE_FENCE_OPEN}\n${hint.recipe}\n${RECIPE_FENCE_CLOSE}\n`;
  const role = hint.role === 'provider' ? ', provider' : '';
  const keys =
    hint.factors === undefined
      ? ''
      : ` 2FA: ${hint.factors.map(key => `'${key.label}' (${key.kind}) [${key.id}]`).join(', ')}.`;
  return `'${hint.account.label}' (${hint.account.id}${role})${as} [${hint.signIn}]: ${how} ${placeWords(hint.place)}.${first}${keys}${seen}${recipe}`;
}

/**
 * How a ferret uses a 2FA key a hint listed. NOT YET SERVED: a hint says it only once the request tools take `factor`
 * and `push` (the code-card and approve-on-phone changes), as the `account_propose` tool is named in {@link ACCOUNT_HINT_NEXT}.
 */
export const ACCOUNT_HINT_FACTOR_NEXT =
  "For a code, request input with the key's id (factor); for a push, request approval (push: true) and wait.";

/** The sentence a hint that listed a sign-in ends with: how a ferret names one and suggests a better recipe. */
const ACCOUNT_HINT_NEXT = 'Name the account when you request input (secretHint) if your brief says which.';

/**
 * The phone-approval sentence every hint ends with, whether or not the account holds a push 2FA key: a sign-in page that
 * says check your phone, tap Yes or tap the number is answered by a `push: true` request (docs/input-requests.md,
 * "Approve on your phone"), which shows the owner the number at once, not by polling the page or `ask_owner`.
 */
export const ACCOUNT_HINT_PHONE =
  'Phone prompt (check your phone, tap Yes, a number): request input with push: true, which raises "Approve on your phone" with the number at once, then input_wait; never poll the page or ask_owner.';

/** What `account_hint` says: each sign-in's line, or that none is saved, and the passkey rule. */
export function accountHintSummary(site: string, hints: readonly AccountHint[], identity?: IdentityAnswer): string {
  return hints.length === 0
    ? `No account for ${site}; request the values as usual and the owner can save them. ${ACCOUNT_HINT_PHONE} ${LOGIN_HINT_PASSKEYS_OFF}`
    : `Accounts for ${site}: ${hints.map(hint => accountHintLine(hint, site)).join(' ')}${identity === undefined ? '' : ` ${identityWords(identity)}`} ${ACCOUNT_HINT_NEXT} ${ACCOUNT_HINT_PHONE} ${LOGIN_HINT_PASSKEYS_OFF}`;
}

/** Which browser identity holds the site's sign-in, in words: one (and the accounts it goes through), or several. */
export function identityWords(answer: IdentityAnswer): string {
  if ('ambiguous' in answer)
    return `Browser identity: held in more than one (${answer.ambiguous.join(', ')}); ask the owner which, never guess.`;
  if ('ambiguousAccounts' in answer)
    return `Browser identity: '${answer.identity}' holds more than one account's sign-in here (${answer.ambiguousAccounts.join(', ')}); ask the owner which to sign in as, never guess.`;
  const through = answer.via.length === 0 ? '' : `, through ${answer.via.join(' → ')}`;
  return `Browser identity: '${answer.identity}'${through}.`;
}

// ── `account.propose` ───────────────────────────────────────────────────────────────────────────

/**
 * A ferret's recipe proposal, keyed by the SIGN-IN it is for. It changes nothing until the owner approves it, unless
 * the owner turned auto-apply on for that one sign-in. THE ONE SCHEMA of the tool.
 */
export const AccountProposeCallSchema = z
  .strictObject({
    tool: z.literal('account.propose'),
    signIn: SignInIdSchema,
    /** The recipe to suggest. Optional only when the call names a browser identity instead. */
    recipe: LoginRecipeSchema.optional(),
    /** The exact origins the recipe would be bound to. Held for the owner like the recipe: a host not bound now is never auto-applied. */
    hosts: RecipeHostsSchema.optional(),
    /** Also say the sign-in is live in this browser identity ("S lives in I"). Held for the owner: not an edge until approved. */
    identity: IdentityKeySchema.optional(),
    why: LoginRecipeProposeRequestSchema.shape.why,
  })
  .refine(call => call.recipe !== undefined || call.identity !== undefined, {
    message: 'suggest a recipe, the browser identity it lives in, or both',
    path: ['recipe'],
  });

// ── Places from match keys ("Save as" on a card) ───────────────────────────────────────────────

/** This machine's short name as a terminal place keeps it (`kirin-box.local` → `kirin-box`); `localhost` if none. */
function shortHostOf(hostName: string): LoginDomain {
  const host = hostName.trim().toLowerCase().split('.')[0] ?? '';
  return LoginDomainSchema.safeParse(host).success ? host : 'localhost';
}

const uniqueKeys = <T>(items: readonly T[]): readonly T[] => [...new Set(items)];

/**
 * The places some match keys make, primary first: one site for the web hosts (if any), then one terminal place per
 * `tool@host` key. What a card's "Save as" adds an account's place from (today's `savedLoginPlaces`, copied).
 */
export function placesOfMatch(match: readonly string[], hostName: string): readonly Place[] {
  const host = shortHostOf(hostName);
  const valid = uniqueKeys(match).filter(key => LoginMatchSchema.safeParse(key).success);
  const webHosts = webHostsOf(valid);
  const places: Place[] = [];
  if (webHosts.length > 0) places.push({ kind: 'site', domains: webHosts, match: webHosts });
  for (const key of valid) {
    const at = key.indexOf('@');
    if (at === -1) continue;
    const tool = key.slice(0, at);
    const target = key.slice(at + 1);
    places.push(
      isRemoteTool(tool) ? { kind: 'terminal', tool, host, dest: target } : { kind: 'terminal', tool, host: target },
    );
  }
  return places;
}
