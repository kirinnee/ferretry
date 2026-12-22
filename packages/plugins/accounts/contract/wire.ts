/**
 * Accounts' wire (§2.1): the ids, places and views other subsystems and the app read, copied field for field from
 * today's `packages/protocol/src/lib/{account-ids,accounts,login-entries,secure-copy,agenda}.ts`. The full route body
 * schemas (sign-ins, 2FA keys, recipes, rules, secure copies) are copied by the port with the code that
 * answers them.
 *
 * NO SAVED VALUE CROSSES THIS WIRE. A password or 2FA seed is sealed in the Vault under a sealed name and is typed by
 * the Vault into a verified target; Accounts holds the index, never the value.
 */
import { SignInRuleStageIdSchema, TwoFactorStageIdSchema } from '@ferretry/core-gate/contract';
import { SecretNameSchema } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import { LoginRecipeProposalIdSchema } from './routes/login-recipes.ts';

export { SignInRuleStageIdSchema, TwoFactorStageIdSchema };

// ─── ids ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** An account's handle is a secret-store name: uppercase letters, digits and underscores. */
export const AccountIdSchema = SecretNameSchema;
export type AccountId = z.infer<typeof AccountIdSchema>;

export const AccountKeySchema = z.string().regex(/^L[0-9A-F]{24}$/u, 'an account key is L and 24 hex digits');
export type AccountKey = z.infer<typeof AccountKeySchema>;

export const SignInIdSchema = z.string().regex(/^si_[0-9a-f]{16}$/u, 'a sign-in id is si_ and 16 hex digits');
export type SignInId = z.infer<typeof SignInIdSchema>;

export const TwoFactorIdSchema = z.string().regex(/^tf_[0-9a-f]{12}$/u, 'a 2FA key id is tf_ and 12 hex digits');
export type TwoFactorId = z.infer<typeof TwoFactorIdSchema>;

export const SignInRuleIdSchema = z
  .string()
  .regex(/^sr_[0-9a-f]{24}$/u, 'a standing sign-in rule is sr_ and 24 hex digits');
export type SignInRuleId = z.infer<typeof SignInRuleIdSchema>;

export const SignInRuleSuggestionIdSchema = z
  .string()
  .regex(/^srg_[0-9a-f]{16}$/u, 'a standing rule suggestion is srg_ and 16 hex digits');

export const SignInRuleRevisionSchema = z.number().int().min(1).max(1_000_000);

/** The sealed name a saved value lives under in the Vault: never the value. */
export const SealedNameSchema = z.string().regex(/^L[0-9A-F]{24}_(?:PASSWORD|TOTP|EXTRA|CODE|NOTE|SSH)_[0-9A-F]{8}$/u);

export const PhoneApprovalIdSchema = z
  .string()
  .regex(/^pa_[0-9a-f]{24}$/u, 'a phone approval id is pa_ and 24 hex digits');
/** A secure copy saved onto an account waits for the owner under this id (`cs_` and 24 hex digits). */
export const CopySaveIdSchema = z.string().regex(/^cs_[0-9a-f]{24}$/u, 'a copy save id is cs_ and 24 hex digits');
export type CopySaveId = z.infer<typeof CopySaveIdSchema>;
/** A stopped sign-in's request (W1-17): `ss_` and 24 hex digits. */
export const SignInStopIdSchema = z
  .string()
  .regex(/^ss_[0-9a-f]{24}$/u, 'a stopped sign-in id is ss_ and 24 hex digits');
/** A password change request (W4-1b): `pc_` and 24 hex digits. */
export const PasswordChangeIdSchema = z
  .string()
  .regex(/^pc_[0-9a-f]{24}$/u, 'a password change id is pc_ and 24 hex digits');
/** A device-code request's id: `dc_` and 24 hex digits. */
export const DeviceCodeIdSchema = z.string().regex(/^dc_[0-9a-f]{24}$/u, 'a device-code id is dc_ and 24 hex digits');
export const PlanIdSchema = z.string().regex(/^[0-9a-f]{32}$/u);

// ─── places ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const MAX_LOGIN_ENTRIES = 256;
export const MAX_SIGN_INS = 512;
export const MAX_SIGN_INS_PER_ACCOUNT = 16;
export const LOGIN_MATCH_MAX = 16;
export const SIGN_IN_PROJECT_MAX_LENGTH = 128;

/** A program@host or a web host, lowercase: the key a sign-in is matched on. */
export const LoginMatchSchema = z
  .string()
  .max(320)
  .regex(
    /^(?:[a-z0-9][a-z0-9._+-]{0,63}@)?[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/u,
    'a program@host or a web host, lowercase',
  );
export type LoginMatch = z.infer<typeof LoginMatchSchema>;

export const LoginDomainSchema = z
  .string()
  .max(260)
  .regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/u, 'a web host, lowercase, like app.vercel.com');
export type LoginDomain = z.infer<typeof LoginDomainSchema>;

export type PlaceKey = LoginMatch;

export const SitePlaceSchema = z
  .strictObject({
    kind: z.literal('site'),
    domains: z.array(LoginDomainSchema).max(LOGIN_MATCH_MAX).readonly(),
    match: z.array(LoginDomainSchema).max(LOGIN_MATCH_MAX).readonly(),
  })
  .refine(place => place.domains.length + place.match.length > 0, 'a site sign-in names at least one host');
export type SitePlace = z.infer<typeof SitePlaceSchema>;

export const REMOTE_TOOLS = ['ssh', 'scp', 'sftp'] as const;
const isRemoteTool = (tool: string): boolean => (REMOTE_TOOLS as readonly string[]).includes(tool);

/** The key a terminal sign-in is matched on: `tool@dest` for ssh/scp/sftp, else `tool@host`. */
export function terminalKey(place: {
  readonly tool: string;
  readonly host: string;
  readonly dest?: string | undefined;
}): string {
  return `${place.tool}@${place.dest ?? place.host}`;
}

export const TerminalPlaceSchema = z
  .strictObject({
    kind: z.literal('terminal'),
    tool: z.string().regex(/^[a-z0-9][a-z0-9._+-]{0,63}$/u, 'a program name, lowercase'),
    host: LoginDomainSchema,
    dest: LoginDomainSchema.optional(),
  })
  .refine(place => place.dest === undefined || isRemoteTool(place.tool), {
    path: ['dest'],
    message: 'only ssh, scp and sftp have a destination',
  })
  .refine(place => place.dest !== undefined || !isRemoteTool(place.tool), {
    path: ['dest'],
    message: 'ssh, scp and sftp name their destination',
  })
  .refine(place => LoginMatchSchema.safeParse(terminalKey(place)).success, {
    message: 'the program and host are too long to be a terminal key',
  });
export type TerminalPlace = z.infer<typeof TerminalPlaceSchema>;

export const PlaceSchema = z.discriminatedUnion('kind', [SitePlaceSchema, TerminalPlaceSchema]);
export type Place = z.infer<typeof PlaceSchema>;

// ─── secure copy ──────────────────────────────────────────────────────────────────────────────────────────────────

export const COPY_HANDLE_PREFIX = 'sealed:';
export const COPY_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/u;

export const CopyNameSchema = z
  .string()
  .regex(COPY_NAME_PATTERN, 'a copy name is a lowercase letter, then up to 39 lowercase letters, digits, _ or -');
export type CopyName = z.infer<typeof CopyNameSchema>;

/** A copy's name, with or without its `sealed:` prefix. */
export const CopyHandleSchema = z
  .string()
  .trim()
  .transform(value => (value.startsWith(COPY_HANDLE_PREFIX) ? value.slice(COPY_HANDLE_PREFIX.length) : value))
  .pipe(CopyNameSchema);

// ─── the `sign-in-approval` ask source ────────────────────────────────────────────────────────────────────────────

/**
 * What a sign-in approval card names, from today's agenda refs: a ferret's rule suggestion (opens the create sheet with NOTHING ticked), a suspended
 * rule, an approve-on-phone push, or a staged 2FA seed. Each names an id only, never an account or a value; Asks' generic answer
 * creates nothing. Only the daemon raises one.
 */
export const SignInApprovalRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('rule-suggestion'), suggestion: SignInRuleSuggestionIdSchema }),
  z.strictObject({ kind: z.literal('rule-suspended'), rule: SignInRuleIdSchema }),
  z.strictObject({ kind: z.literal('phone-approval'), id: PhoneApprovalIdSchema }),
  /** A secure copy a ferret asked to save onto an account (W2-4b): the owner's one Save. The id alone, never the account. */
  z.strictObject({ kind: z.literal('copy-save'), id: CopySaveIdSchema }),
  /** A device code a terminal program printed, shown on the owner's card only (W3-2). */
  z.strictObject({ kind: z.literal('device-code'), id: DeviceCodeIdSchema }),
  z.strictObject({ kind: z.literal('recipe-proposal'), signIn: SignInIdSchema, proposal: LoginRecipeProposalIdSchema }),
  /** A forgotten account<->identity link a fresh fill would have restored: yes links it again, no keeps it forgotten. */
  z.strictObject({
    kind: z.literal('identity-relink'),
    signIn: SignInIdSchema,
    identity: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u),
  }),
  /**
   * ONE approval for a whole sign-in chain, asked under the chain's ROOT (W1-6): the profile and the root sign-in. The
   * children it covers never raise their own, and a root that expired is one ask however many sites hang off it.
   */
  z.strictObject({
    kind: z.literal('sign-in-chain'),
    profile: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u),
    root: SignInIdSchema,
  }),
  /**
   * THE JUST-IN-TIME GRANT (W1-8): the one yes a ferret asks for to sign in through a chain in a browser profile. One ask per
   * ferret, profile and chain root; the card is STANDING, so a second site on the same root joins the open card and a root
   * that expired is a new card. It names ids only.
   */
  z.strictObject({
    kind: z.literal('sign-in-grant'),
    ferret: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u),
    profile: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u),
    root: SignInIdSchema,
  }),
  /** A stopped sign-in (W1-17): the machine's window stopped and the owner has one request with a picture. Names its id only. */
  z.strictObject({ kind: z.literal('sign-in-stop'), stop: SignInStopIdSchema }),
  /** A password change (W4-1b): the owner's one yes. Names its id only. */
  z.strictObject({ kind: z.literal('password-change'), change: PasswordChangeIdSchema }),
  /** A staged 2FA seed waiting for the owner's passkey (S101): the stage alone, never the account. */
  z.strictObject({ kind: z.literal('two-factor-seed'), stage: TwoFactorStageIdSchema }),
]);
export type SignInApprovalRef = z.infer<typeof SignInApprovalRefSchema>;

// ─── config/accounts.yaml (today's config/account-defaults.yaml) ─────────────────────────────────────────────────

const hasDotSegment = (path: string): boolean => path.split('/').some(segment => segment === '.' || segment === '..');

/**
 * THE ACCOUNT SWITCH (W1-10; owner ruling 17 Dec): the one setting that says what a ferret may do with an account.
 * `auto` = Use automatically (never asks), `ask-first` = the just-in-time grant asks, `never` = a ferret never fills it.
 */
export const ACCOUNT_SWITCHES = ['ask-first', 'auto', 'never'] as const;
export const AccountSwitchSchema = z.enum(ACCOUNT_SWITCHES);
export type AccountSwitch = z.infer<typeof AccountSwitchSchema>;

/** The accounts whose switch the owner set, by handle. An account with no entry reads as {@link accountSwitchOf} says. */
export const AccountSwitchesSchema = z
  .record(AccountIdSchema, AccountSwitchSchema)
  .refine(map => Object.keys(map).length <= MAX_LOGIN_ENTRIES, `at most ${String(MAX_LOGIN_ENTRIES)} accounts`);

const DefaultsMapSchema = z
  .record(LoginMatchSchema, AccountIdSchema)
  .refine(map => Object.keys(map).length <= MAX_LOGIN_ENTRIES, `at most ${String(MAX_LOGIN_ENTRIES)} lines`);

/**
 * WHICH ACCOUNT A SIGN-IN CARD OFFERS FIRST, as the owner wrote it. It orders buttons only: the owner's tap is still
 * the permission, and a line can only choose among the sign-ins the daemon matched. So no LINE loosens anything; a `switches` entry set to `auto` does, and `signInApproval` does when turned down.
 */
export const AccountsConfigSchema = z.strictObject({
  /** How strong a just-in-time grant's yes is (W1-8); absent is `app`. Turning it DOWN is a loosening ({@link signInApprovalDifferences}). */
  signInApproval: z.enum(['app', 'passkey', 'off']).optional(),
  /** Docker sign-in (W3-3a2); absent is off. Turning it ON is a loosening ({@link dockerSignInDifferences}). */
  dockerSignIn: z.boolean().optional(),
  /** Each account's ferret switch (W1-10). Setting one to `auto` is a loosening ({@link accountSwitchDifferences}). */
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
  /** For a ferret on the Unfiled board: by its working directory, absolute or `~/…`, the longest prefix wins. */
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
export type AccountsConfig = z.infer<typeof AccountsConfigSchema>;

// ─── the read model other plugins see ─────────────────────────────────────────────────────────────────────────────

/** One sign-in, as anything but Accounts may see it: where it is for and which account, never a value. */
export const SignInSummarySchema = z.strictObject({
  id: SignInIdSchema,
  account: AccountIdSchema,
  place: PlaceSchema,
});
export type SignInSummary = z.infer<typeof SignInSummarySchema>;
