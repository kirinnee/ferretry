/**
 * Logins' wire schemas, copied from today's `@ferretry/protocol` (`fleet-credentials.ts`, `harness-login.ts`,
 * `models.ts`) field for field. Every object stays strict, and no field can carry an access token, a refresh token or a digest of either (docs/secrets.md: no route returns a secret value; the types enforce it).
 *
 * CHANGES FROM TODAY, all renames or clean-slate cuts:
 * - the word is **login**, not credential: `FleetCredential*` is `Login*`, `credentialId` is `loginId`, the path
 *   parameter is `:loginId`;
 * - the harness key is the harness plugin's id (`claude` → `claude-code`), via `HarnessKeyOnWireSchema`, which refuses a key Logins has no behaviour for;
 * - `LoginListSchema.format` is `1` (every stored or served format starts at 1);
 * - small foreign pieces are inlined here instead of imported: `LoginIdSchema`, the secret-name reference is a plain non-empty string,
 *   `InstantSchema`/`NonEmptyStringSchema`/`NonNegativeIntegerSchema` come from `@ferretry/std`;
 * - the budget and disabled views are kept; the reading of them is the port's.
 */
import {
  type Brand,
  HARNESS_HOME_VARIABLES,
  InstantSchema,
  NonEmptyStringSchema,
  NonNegativeIntegerSchema,
} from '@ferretry/std';
import { HalfChoiceSchema, RestingHalfSchema } from './half-setup.ts';
import { AddressedHalfSchema } from './resting-halves.ts';
import { z } from 'zod';
import { ModelDiscoverySchema } from './model-discovery.ts';
import { baseUrlIssue, copilotEnvIssues } from './copilot-provider.ts';
import { opencodeEnvIssues } from './opencode-provider.ts';
import { LoginRenewalSchema } from './renewal-wire.ts';
import { AllowAutoMoveFileSchema, AllowAutoMoveViewSchema, AutoMoveChangeSchema } from './auto-move.ts';
import {
  malformedSecretReference,
  secretReference,
  secretReferencesIn,
  SecretValueSchema,
} from '@ferretry/core-vault/contract';
import { HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { HarnessKeyOnWireSchema } from './harness-words.ts';
import { RegisteredToolSchema } from './registered-tool.ts';
import { nameLooksLikeKey, storedEnvironmentIssue } from './secret-shape.ts';
import { LocalModelsSchema, ModelTierSchema } from './model-catalog-wire.ts';
import { CatalogPriceSchema } from './catalog-price-wire.ts';

export { CatalogPriceSchema } from './catalog-price-wire.ts';

// The model-catalog and installed-model schemas live in './model-catalog-wire.ts'; re-exported so no importer changes.
export {
  ModelTierSchema,
  ModelCatalogEntryViewSchema,
  type ModelCatalogEntryView,
  ModelCatalogViewSchema,
  type ModelCatalogView,
  ModelCatalogRefreshOutcomeSchema,
  type ModelCatalogRefreshOutcome,
  ModelCatalogRefreshResultSchema,
  type ModelCatalogRefreshResult,
  ModelCatalogsViewSchema,
  type ModelCatalogsView,
  LocalModelsStateSchema,
  type LocalModelsState,
  LocalModelSchema,
  type LocalModel,
  LocalModelsSchema,
  type LocalModels,
} from './model-catalog-wire.ts';

const HarnessKindSchema = HarnessKeyOnWireSchema;
const NonEmpty = z.string().min(1);

/**
 * A login's id: the config's own slug (the file name under `logins/`). Branded so Usage and Runtimes can hold one
 * without taking any string. Usage imports this (§2.4: Usage -> Logins).
 */
export type LoginId = Brand<string, 'LoginId'>;
export const LoginIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/u, 'a login id uses only lowercase letters, digits and dashes')
  .max(64)
  .transform(value => value as LoginId);

export const LoginStatusWordSchema = z.enum(['ready', 'refresh_due', 'needs_sign_in', 'checking']);
export type LoginStatusWord = z.infer<typeof LoginStatusWordSchema>;

/** Why the word is what it is: the fleet's closed set, restated (see the module note). */
export const LoginStatusReasonSchema = z.enum([
  'provider_accepted',
  'usage_scope_unavailable',
  'passive_usage_seen',
  'access_current',
  'refresh_accepted',
  'not_checked_yet',
  'api_key',
  'from_environment',
  'host_terminal',
  'credential_unreadable',
  'access_expired_refreshable',
  'access_expiring',
  'last_refresh_old',
  'not_signed_in',
  'access_expired_no_refresh',
  'provider_rejected',
  'refresh_expired',
  'refresh_revoked',
  'refresh_rejected',
  'store_unreachable',
  'secret_not_stored',
  'check_in_flight',
]);
export type LoginStatusReason = z.infer<typeof LoginStatusReasonSchema>;

/** Where a credential is kept (C3). */
export const LoginStoreSchema = z.enum(['host', 'ferretry', 'environment']);
export type LoginStore = z.infer<typeof LoginStoreSchema>;

/** An address a signed-in login goes to in place of its maker's: HTTPS, or HTTP to this machine, with no password and no query in it. */
export const LoginAddressSchema = z
  .string()
  .trim()
  .max(1024)
  .superRefine((value, ctx) => {
    const issue = baseUrlIssue(value) ?? (/[?#]|\$\{/u.test(value) ? 'has more in it than an address' : undefined);
    if (issue !== undefined) ctx.addIssue({ code: 'custom', message: `the address ${issue}` });
  });

/** The provider a login really is, for a `store: environment` login whose harness does not say (a Claude 1-year token). */
export const LoginProviderSchema = z.enum(['anthropic', 'openai']);
export type LoginProvider = z.infer<typeof LoginProviderSchema>;

/** Why a login ended. `time_limit` is the provider's own cap; `refresh_expired` an unrenewable refresh; `revoked` and `rejected` the provider's refusal. */
export const LOGIN_ENDED_REASONS = ['time_limit', 'refresh_expired', 'revoked', 'rejected'] as const;
export const LoginEndedReasonSchema = z.enum(LOGIN_ENDED_REASONS);
export type LoginEndedReason = z.infer<typeof LoginEndedReasonSchema>;

/** One credential's status: the word, the sentence that explains it, and how old the evidence is. */
export const LoginStatusSchema = z.strictObject({
  word: LoginStatusWordSchema,
  /** The word as a person reads it: "Ready", "Refresh due", "Needs sign-in", "Checking". */
  label: NonEmptyStringSchema,
  /** The closed-set reason the fleet decided on, for a client that branches on cause. */
  reason: LoginStatusReasonSchema,
  /** One plain sentence saying why. */
  explanation: NonEmptyStringSchema,
  since: InstantSchema.optional(),
  lastCheckedAt: InstantSchema.optional(),
  /** The newest check could not conclude, so the word rests on older evidence (or none). */
  lastCheckInconclusive: z.boolean(),
  /** The plan the login is on, in our word: Codex's as it says it, Claude's pro, max or ultra. Display, and the weight of the Status number. */
  planType: NonEmptyStringSchema.optional(),
});
export type LoginStatus = z.infer<typeof LoginStatusSchema>;

/** One rate-limit window. No `usedPercent` means nobody measured it: "unknown", never 0%. */
export const LoginUsageWindowSchema = z.strictObject({
  usedPercent: z.number().finite().min(0).optional(),
  resetsAt: InstantSchema.optional(),
});
export type LoginUsageWindow = z.infer<typeof LoginUsageWindowSchema>;

/**
 * Where an environment login's quota or spend is read from, as its preset declares it. The adapters
 * that read each one belong to the usage subsystem (`lib/usage/provider-quota`); this is only the
 * closed set they agree on.
 *
 * - `transcript-pricing` — no provider endpoint: tokens counted from the transcript times known prices.
 * - `none` — nothing to read (a local model): "usage unknown", never a made-up number.
 */
export const ProviderQuotaSourceSchema = z.enum([
  'zai-coding-plan',
  'moonshot-balance',
  'deepseek-balance',
  'minimax-token-plan',
  'openrouter-key',
  'litellm-key-info',
  'vercel-credits',
  'transcript-pricing',
  'none',
]);
export type ProviderQuotaSource = z.infer<typeof ProviderQuotaSourceSchema>;

/** The quota sources that are a PLAN the person pays for by the month, not a key paid by use: the one list "plan or key" is decided from. */
export const PLAN_QUOTA_SOURCES: readonly ProviderQuotaSource[] = ['zai-coding-plan', 'minimax-token-plan'];

/**
 * What a login IS to the money: a `plan` (a sign-in, or a key whose quota source is a plan) or a `key` (every other key, paid by
 * use). Decided from what the login is, never from whether a quota window happens to be read. Pure.
 */
export const loginBilling = (login: {
  readonly store: 'host' | 'ferretry' | 'environment';
  readonly environment?: { readonly quotaSource: ProviderQuotaSource } | undefined;
}): 'plan' | 'key' =>
  login.store !== 'environment' || PLAN_QUOTA_SOURCES.includes(login.environment?.quotaSource ?? 'none')
    ? 'plan'
    : 'key';

/**
 * One window of a provider's quota, in the common shape every adapter maps to. Each field is present
 * only when the provider said it: a missing `used` is unknown, never 0.
 *
 * `label` is `5h`, `week` or `month` for a rolling or calendar window, `key` for an API key's own
 * spending limit and `tools` for a provider's separate tool-call allowance. `unit` says what `used`
 * and `limit` count; `usd` is money.
 */
export const ProviderQuotaWindowSchema = z.strictObject({
  label: z.enum(['5h', 'week', 'month', 'key', 'tools']),
  unit: z.enum(['requests', 'prompts', 'tokens', 'usd']).optional(),
  used: z.number().finite().min(0).optional(),
  limit: z.number().finite().min(0).optional(),
  usedPercent: z.number().finite().min(0).optional(),
  resetsAt: InstantSchema.optional(),
});
export type ProviderQuotaWindow = z.infer<typeof ProviderQuotaWindowSchema>;

/** Money left on a prepaid account or key, in the currency the provider reports it in. */
export const ProviderQuotaBalanceSchema = z.strictObject({
  amount: z.number().finite(),
  currency: z.string().regex(/^[A-Z]{3}$/u, 'a currency is a three-letter ISO code'),
});
export type ProviderQuotaBalance = z.infer<typeof ProviderQuotaBalanceSchema>;

/**
 * Equivalent cost counted from this daemon's own transcripts: the tokens its sessions on the login
 * spent, times known prices. `unpriced` sessions had no price, so the amount is a floor whenever it
 * is above zero.
 */
export const ProviderQuotaSpendSchema = z.strictObject({
  amountUsd: z.number().finite().min(0),
  since: InstantSchema,
  sessions: NonNegativeIntegerSchema,
  unpriced: NonNegativeIntegerSchema,
});
export type ProviderQuotaSpend = z.infer<typeof ProviderQuotaSpendSchema>;

/**
 * An environment login's quota, read the first way that works (docs/provider-quotas.md):
 *
 * 1. `endpoint` — the provider's own usage, quota or balance endpoint;
 * 2. `transcript` — this daemon's transcripts × known pricing;
 * 3. `unknown` — neither answered, and `note` says why. Nothing is made up.
 *
 * Rate-limit headers on the requests a ferret makes itself would sit between 1 and 2, and are a
 * DECLARED GAP: the CLI talks to the provider directly, so the daemon never sees them.
 */
export const ProviderQuotaReadingSchema = z.strictObject({
  source: ProviderQuotaSourceSchema,
  via: z.enum(['endpoint', 'transcript', 'unknown']),
  windows: z.array(ProviderQuotaWindowSchema).readonly(),
  balance: ProviderQuotaBalanceSchema.optional(),
  spend: ProviderQuotaSpendSchema.optional(),
  /** The provider said this login can do no more work now: a window full, or no credit left. */
  exhausted: z.boolean(),
  /** The endpoint or its fields are known from community sources, not the provider's own docs. */
  unverified: z.boolean(),
  /** Why the reading is what it is, in one plain sentence, when that is not obvious. */
  note: NonEmptyStringSchema.optional(),
  at: InstantSchema,
});
export type ProviderQuotaReading = z.infer<typeof ProviderQuotaReadingSchema>;

export const LoginUsageSchema = z.strictObject({
  fiveHour: LoginUsageWindowSchema,
  weekly: LoginUsageWindowSchema,
  /** Which reading the windows came from. Absent when nothing has measured this credential. */
  source: z.enum(['claude-statusline', 'codex-rollout', 'anthropic-usage', 'codex-usage', 'provider-quota']).optional(),
  at: InstantSchema.optional(),
  /**
   * An environment login's provider quota, when one has been read. Absent until somebody watches the
   * login (a screen open, or the Warden or failover asking): quota is never read on an idle timer.
   */
  provider: ProviderQuotaReadingSchema.optional(),
});
export type LoginUsage = z.infer<typeof LoginUsageSchema>;

/** Whether an act is offered for this credential, and the sentence that says why not when it is not. */
export const LoginActSchema = z.discriminatedUnion('available', [
  z.strictObject({ available: z.literal(true) }),
  z.strictObject({ available: z.literal(false), reason: NonEmptyStringSchema }),
]);
export type LoginAct = z.infer<typeof LoginActSchema>;

/** What signing out would do (C7, E25), said before anybody confirms it. */
export const LoginSignOutSchema = z.strictObject({
  available: z.boolean(),
  /** The confirm card's question, consequences included: "Sign out of … ? This also signs out …". */
  sentence: NonEmptyStringSchema,
  /** How many runtimes will need sign-in afterwards. */
  runtimesAffected: NonNegativeIntegerSchema,
  /** `store: host` only: signing out also signs out the person's own CLI on this machine. */
  signsOutTerminal: z.boolean(),
});
export type LoginSignOut = z.infer<typeof LoginSignOutSchema>;

// ── Environment logins (docs/provider-presets.md) ───────────────────────────────────────────────

/**
 * A reference to a cloud credential this machine already has, kept as a REFERENCE and never copied:
 * `aws-profile:<name>`, `gcloud-adc` (the default application-default credentials), `gcloud-adc:<path>`
 * (a credentials file somewhere else) or `azure-cli` (whoever `az login` signed in).
 */
export const CLOUD_CREDENTIAL_KINDS = ['aws-profile', 'gcloud-adc', 'azure-cli'] as const;
export const CloudCredentialKindSchema = z.enum(CLOUD_CREDENTIAL_KINDS);
export type CloudCredentialKind = z.infer<typeof CloudCredentialKindSchema>;

/**
 * Which half of a login that drives both CLIs a variable belongs to (docs/provider-presets.md). Absent:
 * every CLI the login drives is given it.
 */
const HALF_SHAPE = {
  harness: HarnessKindSchema.optional(),
  /** A variable of a TOOL half (`copilot:`, `opencode:`), not of a CLI half: the tool that is given it. */
  tool: z.enum(['copilot', 'opencode']).optional(),
};

/** One variable of an environment login, as it may travel: a value, or a secret's NAME and whether it is set. */
export const LoginEnvironmentVariableSchema = z.discriminatedUnion('kind', [
  /** A plain value — a base URL, a region, a model id. Shown as it is. */
  z.strictObject({ name: NonEmptyStringSchema, kind: z.literal('plain'), value: z.string(), ...HALF_SHAPE }),
  /**
   * A value made from the secret store: `${secret:NAME}`, possibly inside a template. The value is
   * never read; `set` says whether the store holds every secret it names.
   */
  z.strictObject({
    name: NonEmptyStringSchema,
    kind: z.literal('secret'),
    secrets: z.array(NonEmptyStringSchema).min(1).readonly(),
    set: z.boolean(),
    ...HALF_SHAPE,
  }),
  /** A value that looks like a credential and is not a reference. Never shown. */
  z.strictObject({ name: NonEmptyStringSchema, kind: z.literal('hidden'), ...HALF_SHAPE }),
]);
export type LoginEnvironmentVariable = z.infer<typeof LoginEnvironmentVariableSchema>;

/** A cloud credential reference, said in words. */
export const LoginCloudCredentialViewSchema = z.strictObject({
  reference: NonEmptyStringSchema,
  kind: CloudCredentialKindSchema,
  /** "Your AWS profile acme-dev on this machine". */
  sentence: NonEmptyStringSchema,
  /** The variable it is given to the CLI as, when it is given as one (`AWS_PROFILE`). */
  variable: NonEmptyStringSchema.optional(),
});
export type LoginCloudCredentialView = z.infer<typeof LoginCloudCredentialViewSchema>;

/** What a Test of this login would cost, and whether one is offered. */
export const LoginTestActSchema = z.discriminatedUnion('available', [
  z.strictObject({
    available: z.literal(true),
    /** `nothing`: a read such as a model list. `one-token`: one inference capped at one token, asked first. */
    spends: z.enum(['nothing', 'one-token']),
    /** What the Test does, in one sentence a person reads before pressing it. */
    note: NonEmptyStringSchema,
  }),
  z.strictObject({ available: z.literal(false), reason: NonEmptyStringSchema }),
]);
export type LoginTestAct = z.infer<typeof LoginTestActSchema>;

/** The parts of a login that only an environment login has. */
export const LoginEnvironmentSchema = z.strictObject({
  /** The preset it was made from, when there was one and it still exists. */
  preset: z
    .strictObject({ id: NonEmptyStringSchema, label: NonEmptyStringSchema, docs: NonEmptyStringSchema })
    .optional(),
  /** A preset id the login names that this machine no longer has. */
  missingPreset: NonEmptyStringSchema.optional(),
  variables: z.array(LoginEnvironmentVariableSchema).readonly(),
  cloudCredential: LoginCloudCredentialViewSchema.optional(),
  /** Codex only: the model provider it points Codex at. */
  codexProvider: z
    .strictObject({ id: NonEmptyStringSchema, name: NonEmptyStringSchema, baseUrl: NonEmptyStringSchema.optional() })
    .optional(),
  quotaSource: ProviderQuotaSourceSchema,
  /** One sentence for each tool that gets no key from it (`resting-halves.ts`). Absent when every tool does. */
  resting: z.array(NonEmptyStringSchema).min(1).readonly().optional(),
  /** The same tools, in the same order, with what a press can set up. A computer that cannot do it says none, and the sentences stand alone. */
  restingParts: z.array(RestingHalfSchema).min(1).readonly().optional(),
  /** Every secret it names that the store does not hold: "needs: GLM_API_KEY". */
  missingSecrets: z.array(NonEmptyStringSchema).readonly(),
  test: LoginTestActSchema,
});
export type LoginEnvironment = z.infer<typeof LoginEnvironmentSchema>;

/**
 * `POST /v1/logins/:loginId/test`. `allowInference` is the person's consent to a one-token
 * inference, for a provider with no free authenticated read; without it such a Test is refused with
 * `consent_required` and nothing is sent. `half` asks for ONE tool's part alone: its key, at its address, and no other.
 */
export const LoginTestRequestSchema = z.strictObject({
  allowInference: z.boolean().optional(),
  half: AddressedHalfSchema.optional(),
});
export type LoginTestRequest = z.infer<typeof LoginTestRequestSchema>;

/** What one Test proved, as a closed set a screen can branch on. */
export const LoginTestCodeSchema = z.enum([
  'ok',
  'not_set',
  'rejected',
  'rate_limited',
  'timeout',
  'unreachable',
  'provider_error',
  'malformed',
  'vault_damaged',
  'consent_required',
  'not_testable',
  'refused',
]);
export type LoginTestCode = z.infer<typeof LoginTestCodeSchema>;

export const LoginTestResultSchema = z.strictObject({
  loginId: LoginIdSchema,
  ok: z.boolean(),
  code: LoginTestCodeSchema,
  /** One fixed sentence per code. Never a provider body: that could echo anything. */
  message: NonEmptyStringSchema,
  /** What the Test spent. `nothing` when nothing was sent. */
  spent: z.enum(['nothing', 'one-token']),
  latencyMs: z.number().finite().min(0).optional(),
  at: InstantSchema,
});
export type LoginTestResult = z.infer<typeof LoginTestResultSchema>;

/**
 * A login or runtime that is switched off, as a surface shows it (docs/disabling.md). `until` is the instant it
 * switches itself back on; `source` says which switch is holding a RUNTIME off — its own, or its login's.
 */
export const LoginDisabledSchema = z.strictObject({
  reason: NonEmptyStringSchema.max(200).optional(),
  until: InstantSchema.optional(),
  source: z.enum(['login', 'runtime']),
});
export type LoginDisabled = z.infer<typeof LoginDisabledSchema>;

/**
 * Where a login stands against one budget period, best to worst (docs/budgets.md): `over_trigger` means
 * nothing new starts on it; `over_hard` means its running ferrets were stopped too.
 */
export const LoginBudgetLevelSchema = z.enum(['ok', 'over_trigger', 'over_hard']);
export type LoginBudgetLevel = z.infer<typeof LoginBudgetLevelSchema>;

/** One budget period of one login: its limits as written, what this machine spent in it, and when it resets. */
export const LoginBudgetPeriodViewSchema = z.strictObject({
  trigger: z.number().finite().positive().optional(),
  hard: z.number().finite().positive().optional(),
  /** Dollars this machine's sessions on the login cost in the period, priced from their transcripts. */
  spentUsd: z.number().finite().nonnegative(),
  level: LoginBudgetLevelSchema,
  startsAt: InstantSchema,
  resetsAt: InstantSchema,
});
export type LoginBudgetPeriodView = z.infer<typeof LoginBudgetPeriodViewSchema>;

/**
 * A login's spend budget and where it stands. The spend is THIS MACHINE's only: each daemon meters the
 * sessions it runs, so the same login used on another machine spends against that machine's budget.
 */
export const LoginBudgetSchema = z.strictObject({
  /** The zone its days and weeks are counted in. */
  timeZone: NonEmptyStringSchema,
  /** Whether `timeZone` is written in machine.yaml; `false` means it is the host's own zone. */
  timeZoneSet: z.boolean(),
  daily: LoginBudgetPeriodViewSchema.optional(),
  weekly: LoginBudgetPeriodViewSchema.optional(),
  /** The worse of the periods. */
  level: LoginBudgetLevelSchema,
  /** Usage records in the periods whose model has no price: counted here, never as $0. */
  unpriced: NonNegativeIntegerSchema,
  /** Every usage record in the periods, priced or not: what `unpriced` is a part of. Absent: this daemon did not count them. */
  requests: NonNegativeIntegerSchema.optional(),
  /** `false` until the meter has read this login's sessions once since the daemon started. */
  measured: z.boolean(),
  /**
   * A transcript on this login holds more written this period than one read reaches back over, so the
   * spend is counted from where the read could start and may be LOW. Absent: every transcript was read whole.
   */
  partial: z.literal(true).optional(),
});
export type LoginBudget = z.infer<typeof LoginBudgetSchema>;

/**
 * Whether what a budget shows is a FLOOR: some use is not counted (`partial`) or some requests have no price. A floor is below the
 * truth, so it is said as one ("at least $12.40") everywhere it is shown, and the hard limit can act late.
 */
export const budgetIsFloor = (budget: {
  readonly partial?: true | undefined;
  readonly unpriced?: number | undefined;
}): boolean => budget.partial === true || (budget.unpriced ?? 0) > 0;

/** An amount in words, as "at least" when it is a floor. */
export const budgetAmountWords = (amount: string, floor: boolean): string => (floor ? `at least ${amount}` : amount);

/**
 * Whether a budget can be judged at all, and the words when it cannot. A request with no price counts as no dollars, so the
 * spend is a floor; when MOST requests have none, the floor says nothing and a calm bar would be a lie. `undefined`: the
 * priced requests are most of them (or none were counted), so the amount stands as a measure.
 */
export const budgetCannotBeJudged = (unpriced: number, requests: number): string | undefined =>
  requests > 0 && unpriced * 2 > requests
    ? `cannot be judged: ${String(unpriced)} of ${String(requests)} requests have no price`
    : undefined;

/** A login that ended: the sign-in counter it ended at, why, and since when. */
export const LoginEndedSchema = z.strictObject({
  signIn: NonNegativeIntegerSchema,
  reason: LoginEndedReasonSchema,
  since: InstantSchema,
});
export type LoginEnded = z.infer<typeof LoginEndedSchema>;

/** One credential, as the Sign-ins tab shows it. */
export const LoginViewSchema = z.strictObject({
  id: LoginIdSchema,
  harness: HarnessKindSchema,
  /** Every harness it drives, Claude Code first: one for a sign-in, both for an environment login with a `claude-code:` and a `codex:` half. */
  harnesses: z.array(HarnessKeySchema).min(1).readonly(),
  /**
   * The agents this login is OFFERED for newly, when that is fewer than `harnesses` (a maker's own account or key is offered for the
   * maker's own agent only: Anthropic for Claude Code, OpenAI for Codex, Google for Antigravity). Absent: every agent in `harnesses`.
   * `harnesses` stays what a runtime is checked against, so nothing set up another way today is refused (`offered-for.ts`).
   */
  offeredFor: z.array(HarnessKeySchema).min(1).readonly().optional(),
  store: LoginStoreSchema,
  /** The login's email, when the harness recorded one. Display only. */
  email: NonEmptyStringSchema.optional(),
  /** The person's own label (C9). Display only. */
  label: NonEmptyStringSchema.optional(),
  /**
   * Another login of this harness has the same email and the two are not told apart by distinct
   * labels (E26). A surface asks for a label rather than showing two identical rows.
   */
  needsLabel: z.boolean(),
  /** Switched off without deleting it: a start on any runtime of this login refuses, ferrets already on it keep going. */
  disabled: LoginDisabledSchema.optional(),
  /** Its spend budget, when it has one (`budget:` in its file). */
  budget: LoginBudgetSchema.optional(),
  allowAutoMove: AllowAutoMoveViewSchema,
  /** Set by Clone on an empty slot: the machine it was copied from, by the name it gave itself. */
  clonedFrom: NonEmptyStringSchema.optional(),
  /** That machine's daemon id as the copying browser reported it, so a surface can name it by its own label. */
  clonedFromDaemon: NonEmptyStringSchema.optional(),
  /** `store: host`: "Shared with claude in your terminal" (C4). */
  sharedWithTerminal: z.boolean(),
  status: LoginStatusSchema,
  usage: LoginUsageSchema,
  /** The runtimes that use this credential, by name. */
  usedBy: z.array(NonEmptyStringSchema).readonly(),
  /** The names in `usedBy` that Runtimes derived from this login (no runtime file holds them): shown as "made automatically". Absent: none. */
  usedByDerived: z.array(NonEmptyStringSchema).readonly().optional(),
  /**
   * Set when none of the harnesses this login drives has its command installed on this machine, so nothing here can run
   * it. Absent when one does. A surface says which to install; the command was located, never run.
   */
  cliMissing: z.literal(true).optional(),
  /** Whether `POST /v1/logins/sign-in` can sign this credential in. */
  signIn: LoginActSchema,
  /** Whether `POST /v1/logins/:loginId/check` can run. */
  checkNow: LoginActSchema,
  signOut: LoginSignOutSchema,
  /** Set on a signed-in login that may go to an address in place of its maker; `address` is there when it has one. */
  goesTo: z.strictObject({ address: NonEmptyStringSchema.optional() }).optional(),
  /** `store: environment` only: its variables, its preset, what it still needs and its Test. */
  environment: LoginEnvironmentSchema.optional(),
  /** The provider the login really is (a `store: environment` Claude token login says `anthropic`). */
  provider: LoginProviderSchema.optional(),
  /**
   * The sign-in COUNTER: it goes up each time the login is signed in, or a read finds it alive after being dead. Every
   * effect of a login ending is keyed by login id plus this number, so a replay does nothing twice. (Named apart from
   * `signIn`, the act above.) Absent until a reader sets it.
   */
  signInCounter: NonNegativeIntegerSchema.optional(),
  /** Set while the login is ended: which sign-in ended, why and since when. A level, re-stated on every read while it holds. */
  ended: LoginEndedSchema.optional(),
  renewal: LoginRenewalSchema.optional(),
});
export type LoginView = z.infer<typeof LoginViewSchema>;

/**
 * Every login on this machine.
 *
 * `format` is the document version, which starts at 1.
 */
export const LoginListSchema = z.strictObject({
  format: z.literal(1),
  /** This machine's name, as the sign-out sentence names it. */
  machine: NonEmptyStringSchema,
  logins: z.array(LoginViewSchema).readonly(),
});
export type LoginList = z.infer<typeof LoginListSchema>;

/** A person's **Check now**. Empty: a governed caller's confirmation is the `fleet.configure` step-up. */
export const LoginCheckRequestSchema = z.strictObject({});
export type LoginCheckRequest = z.infer<typeof LoginCheckRequestSchema>;

// ── Login changes (today's `credential.*` account changes, owned here) ─────────────────────────────────────────────
//
// A caller names ONE intent and the daemon derives the login file it means, holds it for review, and applies exactly
// what was previewed. The seven intents are the ones a person makes of a single login; a runtime's switch or removal
// along with it (today's `switchRuntimes`/`removeRuntimes`) is Runtimes' to carry out before it asks for the removal.

const POSIX_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const EnvNameSchema = z.string().regex(POSIX_ENV_NAME, 'a POSIX environment variable name');

/**
 * Variables a login's environment may never set, because Ferretry sets them and a second writer would lie. The first
 * three bind a harness to the configuration directory Ferretry derives from the runtime; `CLAUDE_SECURESTORAGE_CONFIG_DIR`
 * binds a Claude runtime to its credential, so a value set here could point a runtime at another login's store.
 */
export const RESERVED_LOGIN_ENV_NAMES = HARNESS_HOME_VARIABLES;

/**
 * The one check every login environment passes, wherever it is written (a login file, a harness half, `login.add`,
 * `login.env`): no reserved variable, and no malformed `${secret:…}` reference (which would be exported as literal
 * text and fail as a credential with no visible cause). A refusal names the KEY only, never the value.
 */
const MAX_ENVIRONMENT_NAME = 128;

const refuseUnsafeEnvironment = (ctx: {
  readonly value: Readonly<Record<string, unknown>>;
  readonly issues: z.core.$ZodRawIssue[];
}): void => {
  for (const [name, value] of Object.entries(ctx.value)) {
    if (name.length > MAX_ENVIRONMENT_NAME) {
      // The record leaves no key out any more, so the rule sees every name. Nothing can vouch that the value under a name this long holds no key.
      ctx.issues.push({
        code: 'custom',
        message: `A variable name is longer than ${MAX_ENVIRONMENT_NAME} characters: a variable name is short, and the value under it is not read`,
        input: name.slice(0, 16),
        path: [name],
        params: { rawSecret: true },
        continue: true,
      });
    } else if (nameLooksLikeKey(name)) {
      // A key typed into the NAME box is a key all the same: it would be written in plain and shown on every device.
      // Neither the name nor a path holding it is carried, so the refusal cannot repeat the key.
      ctx.issues.push({
        code: 'custom',
        message: `A variable name looks like a key: a name is a label, so keep the key in the secret store and write \${secret:NAME} as the value`,
        input: undefined,
        path: [],
        params: { rawSecret: true },
        continue: true,
      });
    } else if (!POSIX_ENV_NAME.test(name)) {
      ctx.issues.push({
        code: 'custom',
        message: `"${name}" must be a POSIX environment variable name`,
        input: name,
        path: [name],
        continue: true,
      });
    } else if ((RESERVED_LOGIN_ENV_NAMES as readonly string[]).includes(name)) {
      ctx.issues.push({
        code: 'custom',
        message: `"${name}" is reserved: Ferretry sets it for the runtime itself`,
        input: name,
        path: [name],
        continue: true,
      });
    } else if (typeof value === 'string' && malformedSecretReference(value) !== undefined) {
      ctx.issues.push({
        code: 'custom',
        message: `"${name}" holds a malformed secret reference: a secret name is uppercase letters, digits and underscores, as in \${secret:WORK_KEY}`,
        input: name,
        path: [name],
        continue: true,
      });
    }
  }
};

/**
 * The longest value a login's environment variable may hold, on the wire and in a file.
 */
const MAX_ENVIRONMENT_VALUE = 4096;

/**
 * The ONE builder of a login's environment record, for the login file, the harness half, `login.add` and `login.env`:
 * the key is any string at the record (a key the record dropped would never reach the stored-secret rule), and
 * `refuseUnsafeEnvironment` refuses every unsafe key (over 128 characters, not POSIX, reserved) and value (malformed
 * reference) together, so a file with two faults reports both.
 */
const loginEnvironment = <V extends z.ZodType>(value: V) => z.record(z.string(), value).check(refuseUnsafeEnvironment);

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What a login FILE's environment may not hold: a secret value, or an address carrying one. The same rule the staging route
 * applies ({@link storedEnvironmentIssue}), so a file written by the config editor or `config_write` is judged as a login
 * add is. A value over 4096 characters (the wire's cap) is refused here, as a marked issue, and is NOT scanned: nothing can
 * vouch that an over-long value holds no key, which is also why the scan stays linear. A refusal names the VARIABLE only,
 * never the value, and is marked `rawSecret`, so the kernel withholds the file's text from `config_read` whatever ELSE is
 * wrong with the file, as for a file holding a raw key. A file that fails is reported invalid: an edit keeps the last good
 * version in effect, but a file saved before this rule is not in effect until it is fixed (the kernel re-checks the accepted
 * text at start).
 */
const refuseStoredSecrets = (ctx: { readonly value: unknown; readonly issues: z.core.$ZodRawIssue[] }): void => {
  // The check runs even when the record's own type check failed, so the value can be anything (null for a blank `env:`).
  // An environment that is not a map, or a value under it that is not a string, cannot be judged, so it is withheld.
  if (!isPlainObject(ctx.value)) {
    ctx.issues.push({
      code: 'custom',
      message: 'env must be a map of NAME: value',
      input: undefined,
      path: [],
      params: { rawSecret: true },
    });
    return;
  }
  for (const [name, value] of Object.entries(ctx.value)) {
    // A name that looks like a key is never repeated, in the message or in the path: the refusal would carry the key.
    const keyName = nameLooksLikeKey(name);
    const label = keyName ? 'A variable' : `"${name}"`;
    const path = keyName ? [] : [name];
    const input = keyName ? undefined : name;
    if (typeof value !== 'string') {
      ctx.issues.push({
        code: 'custom',
        message: `${label}: env must be a map of NAME: value`,
        input,
        path,
        params: { rawSecret: true },
      });
      continue;
    }
    if (value.length > MAX_ENVIRONMENT_VALUE) {
      ctx.issues.push({
        code: 'custom',
        message: `${label} is longer than ${MAX_ENVIRONMENT_VALUE} characters: keep a long value in the secret store and write \${secret:NAME} here`,
        input,
        path,
        params: { rawSecret: true },
      });
      continue;
    }
    const issue = storedEnvironmentIssue(name, value);
    if (issue === undefined) continue;
    ctx.issues.push({
      code: 'custom',
      message:
        issue === 'secret'
          ? `${label} holds a secret: save it in the secret store and write \${secret:NAME} here instead`
          : `${label} is an address holding a ${issue === 'userinfo' ? 'password' : 'key in its query string'}: write the address without it and keep it in the secret store`,
      input,
      path,
      params: { rawSecret: true },
    });
  }
};

/** A login's environment: POSIX names, plain values or `${secret:NAME}` references, no reserved variable, no secret value. */
export const LoginEnvSchema = loginEnvironment(z.string()).check(alwaysRun(refuseStoredSecrets));

/**
 * A check that runs even when an earlier issue (an over-long variable NAME, which the record raises before any check) has
 * already failed the value: zod skips a later check after a non-continuable issue unless it says `when` it runs. The secret
 * rule must run beside every other fault, so a file's text is never shown just because it has a second mistake.
 */
function alwaysRun<T>(check: (payload: z.core.ParsePayload<T>) => void): z.core.$ZodCheck<T> {
  const wrapped = z.check<T>(check);
  wrapped._zod.def.when = () => true;
  return wrapped;
}

const ChangeLabelSchema = NonEmptyStringSchema.max(200);

export const LoginChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('login.add'),
    id: z.string().min(1).max(200),
    /** The CLI. For a preset with both halves, the one listed first. */
    harness: HarnessKindSchema,
    /** `preset` only: the CLIs the login drives, `harness` among them. Absent: every one the preset offers. */
    halves: z.array(HarnessKindSchema).min(1).readonly().optional(),
    label: ChangeLabelSchema.optional(),
    /** Absent (or `ferretry`) is an empty slot Ferretry keeps; `host` is the person's own login, shared in place. */
    store: LoginStoreSchema.optional(),
    /** `store: environment` only: the preset it is made from. */
    preset: NonEmptyStringSchema.max(64).optional(),
    /** `store: environment` only: each variable as a plain value or a `${secret:NAME}` reference. */
    env: loginEnvironment(z.string().max(MAX_ENVIRONMENT_VALUE)).optional(),
    /** `store: environment` only: `aws-profile:<name>`, `gcloud-adc[:<path>]` or `azure-cli`. */
    cloudCredential: NonEmptyStringSchema.max(512).optional(),
  }),
  z.strictObject({
    /**
     * Change an environment login's variables (today's `credential.env`). A variable the list shows as hidden is
     * kept with `{ keep: true }`; a secret is only ever a `${secret:NAME}` reference. `cloudCredential: null` removes
     * the reference.
     */
    kind: z.literal('login.env'),
    id: NonEmptyStringSchema,
    env: loginEnvironment(z.union([z.string().max(MAX_ENVIRONMENT_VALUE), z.strictObject({ keep: z.literal(true) })])),
    /**
     * A tool half's variables, each half named: `copilot` and `opencode` are edited as a half of their own, never as a name
     * among the shared ones (two halves may set one name to two different secrets). A half left out is left exactly as it is;
     * one named replaces that half's variables, a `{ keep: true }` keeping the reference that half already holds.
     */
    tools: z
      .strictObject({
        copilot: loginEnvironment(
          z.union([z.string().max(MAX_ENVIRONMENT_VALUE), z.strictObject({ keep: z.literal(true) })]),
        ).optional(),
        opencode: loginEnvironment(
          z.union([z.string().max(MAX_ENVIRONMENT_VALUE), z.strictObject({ keep: z.literal(true) })]),
        ).optional(),
      })
      .optional(),
    cloudCredential: NonEmptyStringSchema.max(512).nullable().optional(),
  }),
  /** Set up one tool that rests (`half-setup.ts`): the same key at an address of its own, or a key of its own at the maker. */
  z.strictObject({
    kind: z.literal('login.half'),
    id: NonEmptyStringSchema,
    half: AddressedHalfSchema,
    choice: HalfChoiceSchema,
  }),
  z.strictObject({ kind: z.literal('login.label'), id: NonEmptyStringSchema, label: ChangeLabelSchema.nullable() }),
  /** The address a signed-in login goes to; `null` takes it back to its maker. */
  z.strictObject({
    kind: z.literal('login.address'),
    id: NonEmptyStringSchema,
    address: LoginAddressSchema.nullable(),
  }),
  z.strictObject({ kind: z.literal('login.remove'), id: NonEmptyStringSchema }),
  z.strictObject({ kind: z.literal('login.signout'), id: NonEmptyStringSchema }),
  z.strictObject({
    kind: z.literal('login.disable'),
    id: NonEmptyStringSchema,
    reason: NonEmptyStringSchema.max(200).optional(),
    until: InstantSchema.optional(),
  }),
  z.strictObject({ kind: z.literal('login.enable'), id: NonEmptyStringSchema }),
  AutoMoveChangeSchema,
]);
export type LoginChange = z.infer<typeof LoginChangeSchema>;

/**
 * `POST /v1/logins/changes/:changeId/apply` for a change that brings a new key (`login.half` with `fresh`): the key itself, on its way into
 * the secret store. It is in no staged change, no answer and no record. Every other apply sends an empty body, which is not read.
 */
export const LoginChangeKeySchema = z.strictObject({ key: SecretValueSchema });

/**
 * One runtime on a login as it would be once a change landed: whether it can launch and, when it cannot, the sentence
 * that says why (a switched-off login, a login that needs sign-in). Names the runtime and nothing of its configuration.
 * Everything but the name is absent when the plugin that owns runtimes could not say.
 */
export const LoginRuntimePreviewSchema = z.strictObject({
  name: NonEmptyStringSchema,
  harness: HarnessKindSchema.optional(),
  launch: z.strictObject({ available: z.boolean(), reason: NonEmptyStringSchema.optional() }).optional(),
});
export type LoginRuntimePreview = z.infer<typeof LoginRuntimePreviewSchema>;

/** A change held for review: what it does, in sentences, and when the hold ends. */
export const LoginChangeViewSchema = z.strictObject({
  id: NonEmptyStringSchema,
  change: LoginChangeSchema,
  /**
   * The held derived file edit needs the owner's own confirmation (the passkey, bound to this change) because it adds a secret name
   * absent from that login, OR would send the login's key to an address, or by another secret, it did not go to before.
   */
  addsSecretReferences: z.literal(true).optional(),
  summary: NonEmptyStringSchema,
  /** The sentences a confirm card shows: who else it changes, what it signs out, what it leaves behind. */
  consequences: z.array(NonEmptyStringSchema).readonly(),
  /** Secret NAMES (never values) that only a removed login referred to: left in the store, said aloud. */
  orphanedSecrets: z.array(NonEmptyStringSchema).readonly().optional(),
  /** The login files applying it writes, as paths under the config folder (`logins/<id>.yaml`). Absent when it writes none. */
  saves: z.array(NonEmptyStringSchema).readonly().optional(),
  /** The runtimes on the login as the change leaves them, when it touches a login a runtime may be using. */
  runtimes: z.array(LoginRuntimePreviewSchema).readonly().optional(),
  expiresAt: InstantSchema,
  state: z.enum(['pending', 'consumed']),
});
export type LoginChangeView = z.infer<typeof LoginChangeViewSchema>;

/**
 * What applying a change did. `held`: the file was written but it loosens something (a removed budget), so the
 * tighter version stays in effect until the owner confirms; `sentences` say what widened.
 */
export const LoginChangeOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('applied') }),
  z.strictObject({ outcome: z.literal('held'), sentences: z.array(NonEmptyStringSchema).readonly() }),
  z.strictObject({ outcome: z.literal('signed-out'), login: LoginViewSchema }),
  z.strictObject({ outcome: z.literal('sign-out-failed'), reason: NonEmptyStringSchema, login: LoginViewSchema }),
]);
export type LoginChangeOutcome = z.infer<typeof LoginChangeOutcomeSchema>;

/** Every refusal a change answers with, so a client branches on cause. */
export const LOGIN_CHANGE_REFUSAL_CODES = [
  'login_change_refused',
  'login_change_unknown',
  'login_change_expired',
  'login_change_consumed',
  'login_change_stale',
  'login_change_failed',
] as const;
export type LoginChangeRefusalCode = (typeof LOGIN_CHANGE_REFUSAL_CODES)[number];

// ── Provider presets ─────────────────────────────────────────────────────────────────────────────

/** One variable a preset fills in. */
export const PresetVariableSchema = z.strictObject({
  name: NonEmptyStringSchema,
  kind: z.enum(['plain', 'secret']),
  /** A plain variable's value as the preset fills it in; empty when the person must type one. */
  value: z.string().optional(),
  /** A secret variable's suggested secret NAME. */
  secret: NonEmptyStringSchema.optional(),
  /** Whether the login needs it. An optional variable left empty is left out. */
  required: z.boolean(),
  /** Whether an empty value is a deliberate value (`ANTHROPIC_API_KEY: ""`, so a token is the one sent). */
  allowEmpty: z.boolean(),
  /** What it is for, in a few words. */
  description: NonEmptyStringSchema.optional(),
  /**
   * The halves that set it, for a preset that drives both CLIs. Absent: the preset's one CLI. A key only one other tool spends (a GitHub
   * Copilot token) names that tool, so any registered harness key is read here.
   */
  harnesses: z.array(HarnessKeySchema).min(1).readonly(),
});
export type PresetVariable = z.infer<typeof PresetVariableSchema>;

/**
 * A preset's detection clues: hosts a base URL goes to, variable names (`PREFIX_*` for a family) only
 * it uses, and the documented start of its keys. Facts about the provider, never anybody's values.
 */
export const PresetDetectSchema = z.strictObject({
  hosts: z.array(NonEmptyStringSchema).readonly(),
  variables: z.array(NonEmptyStringSchema).readonly(),
  keyPrefixes: z.array(NonEmptyStringSchema).readonly(),
});
export type PresetDetect = z.infer<typeof PresetDetectSchema>;

/**
 * Where a preset sits in the Add a login grid: the providers most people pick, the clouds that host
 * Claude, and what a person runs themselves. A preset with no group is listed after the clouds.
 */
export const PresetGroupSchema = z.enum(['popular', 'cloud', 'self-hosted']);
export type PresetGroup = z.infer<typeof PresetGroupSchema>;

/** A preset, as the Add a login flow offers it. */
export const ProviderPresetViewSchema = z.strictObject({
  id: NonEmptyStringSchema,
  label: NonEmptyStringSchema,
  harness: HarnessKindSchema,
  summary: NonEmptyStringSchema,
  docs: NonEmptyStringSchema,
  /** Its heading in the Add a login grid. Absent when it has none. */
  group: PresetGroupSchema.optional(),
  /** Shipped with Ferretry, or a file in this machine's `config/presets/`. */
  origin: z.enum(['built-in', 'file']),
  variables: z.array(PresetVariableSchema).readonly(),
  /** The cloud credential references it accepts, and the one it suggests. */
  cloudCredential: z
    .strictObject({ kinds: z.array(CloudCredentialKindSchema).min(1).readonly(), suggested: NonEmptyStringSchema })
    .optional(),
  /** Model ids the provider recommends, for display. */
  models: z.array(NonEmptyStringSchema).readonly(),
  test: LoginTestActSchema,
  quota: z.strictObject({ source: ProviderQuotaSourceSchema, note: NonEmptyStringSchema }),
  /** What could not be confirmed against the provider's own documentation, said plainly. */
  unverified: z.array(NonEmptyStringSchema).readonly(),
  /** When its facts were last checked against the provider's documentation (YYYY-MM-DD). */
  verified: NonEmptyStringSchema,
  /** Whether it can be used to add a login here, and why not when it cannot. */
  offered: LoginActSchema,
  /**
   * Each CLI it has a half for, and whether that half is offered: a login from it drives every offered
   * one with one secret (docs/provider-presets.md).
   */
  halves: z
    .array(
      z.strictObject({
        /** The CLI this half is for, or the one other tool that spends the provider's login (a GitHub Copilot token). */
        harness: HarnessKeySchema,
        offered: LoginActSchema,
        /** This CLI's own guide at the provider, when it has one apart from `docs`. */
        docs: NonEmptyStringSchema.optional(),
        models: z.array(NonEmptyStringSchema).readonly(),
      }),
    )
    .min(1)
    .readonly(),
  /** How a pasted set of variables is recognised as this provider's (`@ferretry/fleet/detect`). */
  detect: PresetDetectSchema.optional(),
});
export type ProviderPresetView = z.infer<typeof ProviderPresetViewSchema>;

/**
 * `GET /v1/logins/presets`: every preset this machine offers — the built-in catalogue, then each preset
 * file in `config/presets/` that checks (a broken one is reported by the config status read).
 */
export const ProviderPresetCatalogSchema = z.strictObject({
  presets: z.array(ProviderPresetViewSchema).readonly(),
  /**
   * Every tool the daemon's registry has installed, in its own words: the tool beyond Claude Code and Codex is offered by the
   * same list. `machine`: its own CLI holds the one sign-in for the whole machine, so there is no login to add for it.
   */
  tools: z.array(RegisteredToolSchema).readonly().optional(),
});
export type ProviderPresetCatalog = z.infer<typeof ProviderPresetCatalogSchema>;

// ── A login's sign-in flow (docs/design/harness-login.md) ─────────────────────────────────────────────────

/**
 * A URL a person will be sent to open.
 *
 * `z.url()` alone accepts `javascript:` and `data:`, which is a rendered link this browser would
 * happily activate, so the scheme is checked rather than assumed. Userinfo is refused for the reason
 * `AnalyticsPricingSourceUrlSchema` refuses it: a credential in an address is a credential in every
 * log, screenshot and copy-paste that address reaches. A query string is allowed and required in
 * practice — Claude's authorization URL carries its PKCE challenge and state there.
 */
export const HarnessLoginVerificationUrlSchema = z
  .url()
  .max(4_096)
  .superRefine((value, context) => {
    // A value that is not a URL at all already failed the format check; re-parsing it here would add
    // a second, worse message for the same defect.
    if (!URL.canParse(value)) return;
    const url = new URL(value);
    if (url.protocol !== 'https:') {
      context.addIssue({ code: 'custom', message: 'a verification URL must be https' });
    }
    if (url.username !== '' || url.password !== '') {
      context.addIssue({ code: 'custom', message: 'a verification URL may not carry credentials' });
    }
  });

/**
 * The one-time code a person types at the provider, for a device grant.
 *
 * Bounded and shape-checked because it is rendered verbatim and read aloud: two groups of uppercase
 * alphanumerics joined by a hyphen is what `codex login --device-auth` prints (observed `0IER-FFQW6`
 * at codex-cli 0.145.0). A value that is not that shape is not a user code, and publishing arbitrary
 * text under that label would put unclassified child output on the wire — which §3.3 rule 2 forbids.
 */
export const HarnessLoginUserCodeSchema = z
  .string()
  .regex(/^[0-9A-Z]{3,8}-[0-9A-Z]{3,8}$/u, 'a device user code is two alphanumeric groups joined by a hyphen');

/**
 * What a renewal did to one identity's credential — the sibling of a login, and never a login.
 *
 * A renewal asks the harness to rotate a credential it can already rotate. Nobody is sent anywhere, no
 * browser opens, and the daemon still never holds a token: it drives the harness down an authenticated
 * path that invokes no model, and the harness rewrites its own store. So there is no flow, no window,
 * no verification URL and no return trip — which is why this is one request and one answer rather than
 * the five-route family a login needs.
 *
 * **THIS ENUM IS THE OWNER.** `packages/fleet/src/lib/token-refresh.ts` infers its own
 * `FleetTokenRefreshStatus` from it rather than restating it, because a wire projection narrower than
 * its domain turns a later domain outcome into a 500, and one wider promises a status nothing can
 * produce. Two spellings of one closed set is how those drift.
 *
 * The four that did nothing are four different reasons for having done nothing, and collapsing them is
 * how a report ends up implying a fleet renewed itself when part of it was never looked at:
 *
 * - `renewed` — the harness rotated it, and no browser was opened. The only success.
 * - `not-expired` — some home in this identity still holds a valid access token. A REFUSAL this product
 *   wants to be loud about: a rotating refresh token is spent by being used, so firing at a credential
 *   that needed nothing is the destructive case.
 * - `not-renewable` — there is no refresh token here to spend. This identity needs a person.
 * - `not-required` — it authenticates with a key, so there is no provider token to renew.
 * - `indeterminate` — a home could not be read, so nothing at all is known and nothing was fired.
 * - `unavailable` — the harness CLI this renewal needs is not installed on this host.
 * - `failed` — the path ran and the credential is still not valid.
 */
export const FleetRenewalStatusSchema = z.enum([
  'renewed',
  'not-expired',
  'not-renewable',
  'not-required',
  'indeterminate',
  'unavailable',
  'failed',
]);
export type FleetRenewalStatus = z.infer<typeof FleetRenewalStatusSchema>;

/**
 * What became of the code a sign-in handed out or took in, recognised as a STATE rather than forwarded
 * as text.
 *
 * - `rejected` — Claude refused the code a person brought back. Either it answered
 *   `Invalid code. Please make sure the full code was copied.` and kept waiting (a paste missing its
 *   `#state` half), or it exited after a code was sent (the provider would not exchange it). Both
 *   strings are in the installed CLI's own source (claude-code 2.1.281, `auth login`).
 * - `expired` — Codex's one-time code stopped being waited for before anybody approved it: the daemon's
 *   window closed, or Codex printed `device auth timed out after 15 minutes` (codex-cli 0.156.1). This is
 *   deliberately NOT `rejected`: a device grant takes no code back, so nothing here was refused. A
 *   Claude link whose window closed is `expired` for the same reason.
 *
 * No child output travels with either value — `docs/design/harness-login.md` §3.3 rule 2 forbids that,
 * and a recognised state needs none. They exist because without them a refused code and a code that
 * was never sent look identical: the form clears and nothing says which happened (§6).
 */
export const HarnessLoginLastCodeSchema = z.enum(['rejected', 'expired']);
export type HarnessLoginLastCode = z.infer<typeof HarnessLoginLastCodeSchema>;

/** Every flow state carries these, in every state, so a reader never has to ask which flow it holds. */
const flowShape = {
  flowId: NonEmptyStringSchema,
  /** The account-model credential being signed in. */
  loginId: LoginIdSchema,
  identity: NonEmptyStringSchema,
  startedAt: InstantSchema,
  /** When this flow is abandoned and its child killed. Bounded in minutes, never open-ended. */
  expiresAt: InstantSchema,
  /**
   * Set only on a START's answer, when the start picked up the sign-in already running for this
   * credential instead of launching a second one. A surface says so, and offers to start over.
   */
  resumed: z.literal(true).optional(),
};

/** Present in `failed` on both flows: what went wrong, and the host command that always works. */
const failureShape = {
  reason: NonEmptyStringSchema,
  /**
   * The way back, named at the point of failure.
   *
   * `fy login signin <id>` inherits a terminal and keeps working when every assumption this flow
   * makes about somebody else's CLI is false, so it is the fallback for the whole feature — and a
   * refusal that did not name it would strand the person who most needs it.
   */
  remedy: NonEmptyStringSchema,
  /**
   * Set when the flow ended BECAUSE of the code — refused, or no longer waited for — so a surface can say
   * so and offer a fresh one instead of a host command. Absent for every other failure.
   */
  lastCode: HarnessLoginLastCodeSchema.optional(),
  /**
   * Set when the harness's own login finished cleanly but the credential's store then held no usable
   * login. The login may simply have landed late, or somewhere the daemon could not read at that moment,
   * so a surface offers to LOOK AGAIN — a `{ method: 'recheck' }` submission, which re-reads the store
   * without signing in again. `reason` says which places were checked and what each held.
   */
  recheck: z.literal(true).optional(),
  /**
   * Set when the harness's own program is not on the machine, so there was nothing to sign in with: a surface offers to
   * install it and to look again, instead of a fresh sign-in that would end the same way.
   */
  missingTool: z.literal(true).optional(),
};

/**
 * Claude's own login, as a state machine.
 *
 * `awaiting-code` is where this flow differs from Codex's: Claude has no device grant, so the person
 * opens the URL, signs in, and the provider's hosted page shows them a code to bring back. There is no
 * localhost callback anywhere in this path.
 */
export const ClaudeLoginFlowSchema = z.discriminatedUnion('state', [
  z.strictObject({ harness: z.literal('claude-code'), ...flowShape, state: z.literal('starting') }),
  z.strictObject({
    harness: z.literal('claude-code'),
    ...flowShape,
    state: z.literal('awaiting-code'),
    verificationUrl: HarnessLoginVerificationUrlSchema,
    /**
     * Claude refused the last code and is waiting for another. Only `rejected` can happen here — a flow
     * still awaiting a code has not expired. Cleared by the next submission.
     */
    lastCode: HarnessLoginLastCodeSchema.extract(['rejected']).optional(),
    /** A code is with Claude and its answer is still out, so there is nothing to bring back right now. */
    checking: z.literal(true).optional(),
  }),
  z.strictObject({ harness: z.literal('claude-code'), ...flowShape, state: z.literal('complete') }),
  z.strictObject({ harness: z.literal('claude-code'), ...flowShape, state: z.literal('failed'), ...failureShape }),
]);
export type ClaudeLoginFlow = z.infer<typeof ClaudeLoginFlowSchema>;

/**
 * Codex's own login, as a state machine — either of its two sign-ins.
 *
 * `awaiting-approval` carries BOTH values the provider prints, because a device grant needs both: the
 * URL to open and the code to type there. There is no submission — the child polls the provider and
 * exits on its own, so this flow has nothing for a person to bring back.
 *
 * `awaiting-callback` is the LINK sign-in: `verificationUrl` is the provider's authorize page, and
 * the person brings back the address their browser was sent to afterwards. `finishing` is the moment
 * after that address reached Codex, while Codex redeems it with the provider. The address itself is
 * never on the wire, in either state.
 */
export const CodexLoginFlowSchema = z.discriminatedUnion('state', [
  z.strictObject({ harness: z.literal('codex'), ...flowShape, state: z.literal('starting') }),
  z.strictObject({
    harness: z.literal('codex'),
    ...flowShape,
    state: z.literal('awaiting-approval'),
    verificationUrl: HarnessLoginVerificationUrlSchema,
    userCode: HarnessLoginUserCodeSchema,
  }),
  z.strictObject({
    harness: z.literal('codex'),
    ...flowShape,
    state: z.literal('awaiting-callback'),
    verificationUrl: HarnessLoginVerificationUrlSchema,
    /**
     * Codex said device-code sign-in is not available for this account, so the daemon moved this flow to
     * the link sign-in by itself. Set only then, so a surface can say why the screen changed.
     */
    deviceCode: z.literal('unavailable').optional(),
  }),
  z.strictObject({ harness: z.literal('codex'), ...flowShape, state: z.literal('finishing') }),
  z.strictObject({ harness: z.literal('codex'), ...flowShape, state: z.literal('complete') }),
  z.strictObject({ harness: z.literal('codex'), ...flowShape, state: z.literal('failed'), ...failureShape }),
]);
export type CodexLoginFlow = z.infer<typeof CodexLoginFlowSchema>;

/**
 * The transport union, so one route can answer for either harness.
 *
 * A plain union rather than a third discriminated union over `harness`: the two members are already
 * disjoint on that field, and nesting one discriminated union inside another would make the schema's
 * shape depend on how a library flattens discriminators. A reader narrows on `harness` and then holds
 * exactly one harness's own state union — never a merged one.
 */
export const HarnessLoginFlowSchema = z.union([ClaudeLoginFlowSchema, CodexLoginFlowSchema]);
export type HarnessLoginFlow = z.infer<typeof HarnessLoginFlowSchema>;

/**
 * How a Codex sign-in is done. Claude has one way, so this applies to Codex alone.
 *
 * - `device-code` — the default. A link and a one-time code typed AT the provider; nothing comes back.
 * - `link` — Codex's own browser login. The provider sends the browser to a `localhost` address on
 *   the host, which a phone cannot load, and the person pastes that address back. It exists because an
 *   account or workspace can turn device codes off, and then this is the only way in from a browser.
 */
export const HarnessLoginCodexMethodSchema = z.enum(['device-code', 'link']);
export type HarnessLoginCodexMethod = z.infer<typeof HarnessLoginCodexMethodSchema>;

/** Start one login. The caller names a CREDENTIAL — never a command, never a path. */
export const HarnessLoginStartRequestSchema = z.strictObject({
  /**
   * The account-model credential to sign in (design §4.6, §7): every runtime on it, or none yet — an
   * empty slot is signed in before anything uses it.
   */
  loginId: LoginIdSchema,
  /** Codex only: which of its two sign-ins to run. Absent means a device code. */
  method: HarnessLoginCodexMethodSchema.optional(),
  /**
   * Start over. A credential has at most one running sign-in, and a start without this picks that one
   * up (`resumed`). With it, the running one is ended — its child killed and waited for, so a Codex
   * link frees the machine's callback port — and a fresh one starts in its place.
   */
  restart: z.literal(true).optional(),
});
export type HarnessLoginStartRequest = z.infer<typeof HarnessLoginStartRequestSchema>;

/**
 * The one value a person brings back: Claude's code, or the address a Codex link sign-in ended on.
 *
 * WRITE-ONLY AND SINGLE-USE. It is written to the harness child's stdin and retained nowhere: not in a
 * status, not in an error message, not in a log line, not in the grant audit journal. Non-retention is
 * the protection, not redaction — the secrets redactor masks values the vault holds, and this value is
 * never stored anywhere for it to mask.
 *
 * Bounded generously rather than shape-checked: what a provider's hosted page shows a person is that
 * provider's business and has already changed once. A bound stops an unbounded body; a pattern would
 * refuse a legitimate code the day the format moves.
 */
const HarnessLoginCodeSubmitSchema = z.strictObject({
  code: z.string().min(1).max(4_096),
});

/**
 * What a person can send to a sign-in: the value they brought back, or — for a Codex device code that did
 * not work — "use a link instead", or — for a sign-in that ended {@link failureShape} `recheck` — "look
 * for the login again", which reads the credential's store once more and launches nothing. Each rides the
 * same request because it is the same consent: the step-up this sign-in was started under covers the
 * credential, not the method.
 */
export const HarnessLoginSubmitRequestSchema = z.union([
  HarnessLoginCodeSubmitSchema,
  z.strictObject({ method: z.literal('link') }),
  z.strictObject({ method: z.literal('recheck') }),
]);
export type HarnessLoginSubmitRequest = z.infer<typeof HarnessLoginSubmitRequestSchema>;

/**
 * What a submission did, in four outcomes that are four different next actions.
 *
 * Modelled on `POST /v1/sessions/:sessionId/answer`, and `unconfirmed` is the member that matters
 * most: "nobody can say whether that code reached the child" is a real outcome — the child may have
 * exited between the write and the read — and reporting it as a failure would invite a retry that
 * cannot help, while reporting it as success would claim something nobody knows.
 *
 * `refused` is also the answer a Codex flow always gives, because Codex has no return trip. That is
 * information rather than an error: the person should be typing the code at the provider, not here.
 */
export const HarnessLoginSubmissionSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('accepted'), flow: HarnessLoginFlowSchema }),
  z.strictObject({ outcome: z.literal('refused'), reason: NonEmptyStringSchema }),
  z.strictObject({ outcome: z.literal('conflict'), reason: NonEmptyStringSchema }),
  z.strictObject({ outcome: z.literal('unconfirmed'), reason: NonEmptyStringSchema }),
]);
export type HarnessLoginSubmission = z.infer<typeof HarnessLoginSubmissionSchema>;

// ── The Claude 1-year token login (request and answer shapes only; no route serves them yet) ──────────────────────────

/** `POST /v1/logins/:loginId/token/start` answers where the person signs in; the token itself never leaves the daemon. */
export const LoginTokenStartResponseSchema = z.strictObject({ url: HarnessLoginVerificationUrlSchema });
export type LoginTokenStartResponse = z.infer<typeof LoginTokenStartResponseSchema>;

/**
 * `POST /v1/logins/:loginId/token/code`: the one code a person brings back. WRITE-ONLY AND SINGLE-USE, like
 * {@link HarnessLoginCodeSubmitSchema}: kept nowhere, in no status, message or log line.
 */
export const LoginTokenCodeRequestSchema = z.strictObject({ code: z.string().min(1).max(4_096) });
export type LoginTokenCodeRequest = z.infer<typeof LoginTokenCodeRequestSchema>;

/** The answer to a code: `{ ok: true }`, or a refusal in a sentence (the token is never in either). */
export const LoginTokenCodeResponseSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), reason: NonEmptyStringSchema }),
]);
export type LoginTokenCodeResponse = z.infer<typeof LoginTokenCodeResponseSchema>;

// ── Config files (§9.2): `logins/<id>.yaml`, `endpoints/<id>.yaml`, `models/<name>.yaml` ──────────────────────────
//
// COPIED from today's `packages/fleet/src/lib/account/{schema,budget,disabled,environment}.ts`,
// `presets/schema.ts` and `models/schema.ts`. PARTIAL, on purpose and declared: the cross-field `.check()` rules
// (halves must name a usable half, a Codex provider's key variable must be one of the login's `env`, a catalog has
// exactly one default model, anthropic prices state both cache-write lifetimes, a preset's test key variable must be a
// secret) are logic, not shape; the port brings them across with the schemas it writes tests for. The kernel's config
// layer separately refuses a raw secret in any file, so `env` values here are plain strings that may hold
// `${secret:NAME}`.

const YYYY_MM_DD = /^\d{4}-\d{2}-\d{2}$/u;
const Text = z.string().min(1).max(600);

/** A login's id: the file name under `logins/`. Same grammar as {@link LoginIdSchema}. */
export const LOGIN_NAME = /^[a-z0-9][a-z0-9-]*$/u;

/** Switched off without deleting it (docs/disabling.md): `until` is an instant or a calendar date. */
export const LoginDisabledFileSchema = z.strictObject({
  reason: z.string().trim().min(1).max(200).optional(),
  until: z
    .string()
    .refine(
      value => z.iso.datetime({ offset: true }).safeParse(value).success || z.iso.date().safeParse(value).success,
      {
        message: 'write "until" as a date (2026-11-01) or a time (2026-11-01T09:00:00Z)',
      },
    )
    .optional(),
});
export type LoginDisabledFile = z.infer<typeof LoginDisabledFileSchema>;

const BudgetAmountSchema = z.number().finite().positive();

/** One budget period's two levels. Either may be left out; the hard one is not below the trigger. */
export const BudgetLimitSchema = z
  .strictObject({ trigger: BudgetAmountSchema.optional(), hard: BudgetAmountSchema.optional() })
  .refine(limit => limit.trigger !== undefined || limit.hard !== undefined, {
    message: 'a budget period needs a "trigger", a "hard" limit, or both',
  })
  .refine(limit => limit.trigger === undefined || limit.hard === undefined || limit.hard >= limit.trigger, {
    message: 'the hard limit must not be below the trigger',
  });
export type BudgetLimit = z.infer<typeof BudgetLimitSchema>;

/** A daily and/or weekly spend budget in US dollars (docs/budgets.md). */
export const BudgetSchema = z
  .strictObject({ daily: BudgetLimitSchema.optional(), weekly: BudgetLimitSchema.optional() })
  .refine(budget => budget.daily !== undefined || budget.weekly !== undefined, {
    message: 'a budget needs a "daily" or a "weekly" limit; remove "budget" to have none',
  });
export type Budget = z.infer<typeof BudgetSchema>;
export const BUDGET_PERIODS = ['daily', 'weekly'] as const;

/** The Codex model provider an environment login points Codex at. */
export const CodexProviderSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/u, 'use lowercase letters, digits, dashes and underscores'),
  name: z.string().min(1).max(100).optional(),
  baseUrl: z.string().min(1).max(512).optional(),
  keyVariable: EnvNameSchema.optional(),
  model: z.string().min(1).max(120).optional(),
  queryParams: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u), z.string().max(200)).optional(),
});

/** `aws-profile:<name>`, `gcloud-adc`, `gcloud-adc:<path>` or `azure-cli`: a reference, never a copy. */
export const CloudCredentialReferenceSchema = z
  .string()
  .regex(/^(aws-profile:.+|gcloud-adc(:.+)?|azure-cli)$/u, 'aws-profile:<profile>, gcloud-adc[:<path>] or azure-cli');

/** One harness's half of an environment login. */
export const LoginHalfSchema = z.strictObject({
  env: LoginEnvSchema.default({}),
  codexProvider: CodexProviderSchema.optional(),
});

/**
 * GitHub Copilot's half: the one `LoginHalfSchema` shape, but its variables are judged by the rules the preset files share
 * (`copilot-provider.ts`): the four names, the key as exactly one reference, plain selectors, an HTTPS-or-loopback address.
 */
export const CopilotHalfSchema = z.strictObject({
  env: LoginEnvSchema.default({}).superRefine((env, ctx) => {
    for (const message of copilotEnvIssues(env)) ctx.addIssue({ code: 'custom', message });
  }),
  codexProvider: CodexProviderSchema.optional(),
});

/** OpenCode's half: judged by the rule the preset files share (`opencode-provider.ts`): provider key variables only, each key one whole reference. */
export const OpencodeHalfSchema = z.strictObject({
  env: LoginEnvSchema.default({}).superRefine((env, ctx) => {
    for (const message of opencodeEnvIssues(env)) ctx.addIssue({ code: 'custom', message });
  }),
  codexProvider: CodexProviderSchema.optional(),
});

/** How a login is kept: the host's own sign-in, Ferretry's own copy of a harness login, or environment variables. */
export const LoginStoreFileSchema = z.enum(['host', 'ferretry', 'environment']);

/**
 * A login's long-lived token, as a login file names it: exactly one `${secret:NAME}` reference and nothing else. The
 * value is in the Vault; a raw token (or a reference mixed with text) is refused.
 */
export const LoginTokenReferenceSchema = z.string().refine(
  value => {
    const names = secretReferencesIn(value);
    const [name] = names;
    return names.length === 1 && name !== undefined && value === secretReference(name);
  },
  { message: 'a token is written as exactly one secret reference, like ${secret:CLAUDE_TOKEN_WORK}' },
);

/** `config/logins/<id>.yaml`. A secret travels as `${secret:NAME}`, never a value. */
export const LoginFileSchema = z.strictObject({
  harness: HarnessKindSchema,
  store: LoginStoreFileSchema.default('ferretry'),
  provider: LoginProviderSchema.optional(),
  token: LoginTokenReferenceSchema.optional(),
  tokenIssuedAt: InstantSchema.optional(),
  /** A signed-in login only: where the sign-in is sent in place of its maker (a gateway). A login of variables names its address there. */
  address: LoginAddressSchema.optional(),
  label: z.string().min(1).optional(),
  // pool was removed (F9010); an old file may still carry it, and it is ignored.
  pool: z
    .unknown()
    .transform((): undefined => undefined)
    .optional(),
  clonedFrom: z.string().min(1).optional(),
  clonedFromDaemon: z.string().min(1).optional(),
  clonedFromKey: z.string().min(1).optional(),
  disabled: LoginDisabledFileSchema.optional(),
  budget: BudgetSchema.optional(),
  allowAutoMove: AllowAutoMoveFileSchema,
  env: LoginEnvSchema.optional(),
  preset: z.string().min(1).max(64).optional(),
  cloudCredential: CloudCredentialReferenceSchema.optional(),
  codexProvider: CodexProviderSchema.optional(),
  claude: LoginHalfSchema.optional(),
  codex: LoginHalfSchema.optional(),
  /** What GitHub Copilot is given on the owner's own provider: `COPILOT_PROVIDER_*` and `COPILOT_MODEL`, the key a `${secret:NAME}`. */
  copilot: CopilotHalfSchema.optional(),
  /** What OpenCode is given on the owner's own provider: a provider key variable (`ZHIPU_API_KEY`), the key a `${secret:NAME}`. */
  opencode: OpencodeHalfSchema.optional(),
});
export type LoginFile = z.infer<typeof LoginFileSchema>;

/**
 * An environment login's own variables as Runtimes reads them to build a runtime's home (`LoginsApi.environmentTemplates`):
 * the login file's variable TEMPLATES, exactly as written. A value is plain text or contains `${secret:NAME}` references;
 * the file schema refuses a raw secret, so no value of a secret is here to be read, and nothing else of the file travels
 * (not its budget, not its text).
 */
export const EnvironmentLoginTemplateSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('templates'),
    id: z.string().min(1),
    harness: HarnessKindSchema,
    env: LoginEnvSchema.optional(),
    preset: z.string().min(1).max(64).optional(),
    cloudCredential: CloudCredentialReferenceSchema.optional(),
    codexProvider: CodexProviderSchema.optional(),
    claude: LoginHalfSchema.optional(),
    codex: LoginHalfSchema.optional(),
    copilot: CopilotHalfSchema.optional(),
    opencode: OpencodeHalfSchema.optional(),
  }),
  /**
   * A login a variable of whose version IN EFFECT holds something that looks like a raw secret (a broken file keeps its last
   * good version, and an edit that waits for the owner keeps the tighter one: both go on giving that version): its NAME and
   * its variable NAMES only, never a value.
   */
  z.strictObject({
    kind: z.literal('withheld'),
    id: z.string().min(1),
    harness: HarnessKindSchema,
    variables: z.array(z.string().min(1)).readonly(),
  }),
]);
export type EnvironmentLoginTemplate = z.infer<typeof EnvironmentLoginTemplateSchema>;

const PresetVariableFileSchema = z
  .strictObject({
    value: z.string().max(1024).optional(),
    /** The secret's suggested NAME in the store; the login holds `${secret:NAME}`. */
    secretName: z.string().min(1).max(100).optional(),
    required: z.boolean().default(true),
    allowEmpty: z.boolean().default(false),
    description: Text.optional(),
  })
  .refine(variable => (variable.value === undefined) !== (variable.secretName === undefined), {
    message: 'a preset variable is exactly one of "value" or "secretName"',
  });

const ProbeShape = {
  url: z.string().min(1).max(512),
  keyVariable: EnvNameSchema,
  header: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/u)
    .default('authorization'),
  scheme: z.string().max(32).default('Bearer'),
  headers: z.record(z.string().regex(/^[a-z0-9-]{1,64}$/u), z.string().max(200)).default({}),
  note: Text,
};

/** How a login made from the preset is tested: a free read, one capped inference with consent, a local read, or none. */
export const PresetTestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('request'), ...ProbeShape }),
  z.strictObject({ kind: z.literal('inference'), ...ProbeShape, body: z.string().min(2).max(2048) }),
  z.strictObject({ kind: z.literal('local'), url: z.string().min(1).max(512), note: Text }),
  z.strictObject({ kind: z.literal('none'), reason: Text }),
]);

const PresetHalfFileSchema = z.strictObject({
  docs: z.url().optional(),
  env: z.record(EnvNameSchema, PresetVariableFileSchema).default({}),
  codexProvider: CodexProviderSchema.optional(),
  models: z.array(z.string().min(1).max(120)).default([]),
  unavailable: Text.optional(),
});

/** `config/endpoints/<id>.yaml`: a provider preset as data, so an OpenAI- or Anthropic-style endpoint needs no code (§4.4). */
export const EndpointFileSchema = z.strictObject({
  label: z.string().min(1).max(80),
  summary: Text,
  group: PresetGroupSchema.optional(),
  docs: z.url(),
  verified: z.string().regex(YYYY_MM_DD, { message: 'write the date as YYYY-MM-DD' }),
  unverified: z.array(Text).default([]),
  harness: HarnessKindSchema.optional(),
  env: z.record(EnvNameSchema, PresetVariableFileSchema).optional(),
  codexProvider: CodexProviderSchema.optional(),
  models: z.array(z.string().min(1).max(120)).optional(),
  claude: PresetHalfFileSchema.optional(),
  codex: PresetHalfFileSchema.optional(),
  cloudCredential: z
    .strictObject({ kinds: z.array(CloudCredentialKindSchema).min(1), suggested: z.string().min(1) })
    .optional(),
  test: PresetTestSchema,
  quota: z.strictObject({ source: ProviderQuotaSourceSchema, note: Text }),
  catalog: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)
    .optional(),
  pricing: z.string().min(1).max(64).optional(),
  unavailable: Text.optional(),
  detect: z
    .strictObject({
      hosts: z.array(z.string().min(1)).default([]),
      variables: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*\*?$/u)).default([]),
      keyPrefixes: z.array(z.string().regex(/^[A-Za-z0-9_-]{3,24}$/u)).default([]),
    })
    .optional(),
});
export type EndpointFile = z.infer<typeof EndpointFileSchema>;

/** A model id as a CLI is handed it. */
export const ModelIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9~][A-Za-z0-9._:~/@+-]{0,159}$/u, 'letters, digits and . _ : ~ / @ + -, without spaces');

const EffortSchema = z.string().regex(/^[a-z]{2,12}$/u);

/**
 * What Usage reads to price a session at list price (`LoginsApi.modelPrices`): each catalog in effect, each half's models THAT STATE
 * A PRICE with the whole of it, and Claude Code's tier slots as bare model ids (`opus` -> its model). Public data, no credential.
 */
export const ModelPriceHalfSchema = z.strictObject({
  models: z.array(z.strictObject({ id: ModelIdSchema, price: CatalogPriceSchema })).readonly(),
  /** The models that state NO list price, each with the maker's own reason in one sentence (the catalog's `noPrice`). */
  unpriced: z
    .array(z.strictObject({ id: ModelIdSchema, why: z.string().min(1).max(300) }))
    .readonly()
    .optional(),
  tiers: z
    .strictObject({
      opus: ModelIdSchema.optional(),
      sonnet: ModelIdSchema.optional(),
      haiku: ModelIdSchema.optional(),
    })
    .optional(),
});
export const ModelPriceCatalogSchema = z.strictObject({
  id: z.string().min(1),
  claude: ModelPriceHalfSchema.optional(),
  codex: ModelPriceHalfSchema.optional(),
  // The later harness halves. Their models were priced nowhere before: only claude and codex were read.
  gemini: ModelPriceHalfSchema.optional(),
  copilot: ModelPriceHalfSchema.optional(),
  kiro: ModelPriceHalfSchema.optional(),
  opencode: ModelPriceHalfSchema.optional(),
});
export type ModelPriceCatalog = z.infer<typeof ModelPriceCatalogSchema>;

export const CatalogModelSchema = z.strictObject({
  id: ModelIdSchema,
  label: z.string().min(1).max(80),
  tier: ModelTierSchema,
  suffix: z
    .string()
    .regex(/^\[[a-z0-9]{1,8}\]$/u)
    .optional(),
  context: z.number().int().positive().max(100_000_000).optional(),
  /** The OWNER's own number for this model (a machine's `config/models/<id>.yaml`): it beats the list and a harness's report. */
  ownContext: z.number().int().positive().max(100_000_000).optional(),
  reasoning: z.boolean().optional(),
  efforts: z.array(EffortSchema).default([]),
  defaultEffort: EffortSchema.optional(),
  default: z.boolean().default(false),
  note: Text.optional(),
  price: CatalogPriceSchema.optional(),
  /** Why it has no list price, in one sentence (never with a price). */
  noPrice: Text.optional(),
  retires: z.string().regex(YYYY_MM_DD).optional(),
});

const SlotValueSchema = z.string().regex(/^[A-Za-z0-9~][A-Za-z0-9._:~/@+-]{0,159}(?:\[[a-z0-9]{1,8}\])?$/u);

const CatalogHalfFileSchema = z.strictObject({
  docs: z.url().optional(),
  /** Claude Code's tier slots (opus, sonnet, haiku, subagent). */
  tiers: z
    .strictObject({
      opus: SlotValueSchema.optional(),
      sonnet: SlotValueSchema.optional(),
      haiku: SlotValueSchema.optional(),
      subagent: SlotValueSchema.optional(),
    })
    .optional(),
  models: z.array(CatalogModelSchema).min(1),
});

/** `config/models/<name>.yaml`: a model catalog a login offers. */
export const ModelCatalogFileSchema = z.strictObject({
  label: z.string().min(1).max(80),
  docs: z.url(),
  verified: z.string().regex(YYYY_MM_DD, { message: 'write the date as YYYY-MM-DD' }),
  unverified: z.array(Text).default([]),
  customIds: z.boolean().default(false),
  detect: z.enum(['ollama']).optional(),
  claude: CatalogHalfFileSchema.optional(),
  codex: CatalogHalfFileSchema.optional(),
  gemini: CatalogHalfFileSchema.optional(),
  copilot: CatalogHalfFileSchema.optional(),
  kiro: CatalogHalfFileSchema.optional(),
  opencode: CatalogHalfFileSchema.optional(),
});
export type ModelCatalogFile = z.infer<typeof ModelCatalogFileSchema>;

/**
 * Public catalog, verified discovery, preset names and local model metadata for runtime pickers.
 * No login, key, variable value or credential is in it; variables are named only.
 */
export const ModelCatalogSourcesSchema = z.strictObject({
  discovery: ModelDiscoverySchema.optional(),
  catalogs: z.record(
    z.string().min(1),
    ModelCatalogFileSchema.extend({
      id: z.string().min(1),
      origin: z.enum(['built-in', 'published', 'file']),
    }),
  ),
  presets: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        /** The catalog a login made from the preset reads, by id. */
        catalog: z.string().min(1).optional(),
        /** The variable NAMES each half takes: the ones a catalog pin never replaces. */
        variables: z.strictObject({
          claude: z.array(z.string().min(1)).readonly().optional(),
          codex: z.array(z.string().min(1)).readonly().optional(),
        }),
      }),
    )
    .readonly(),
  local: z.strictObject({ ollama: LocalModelsSchema.optional() }).optional(),
});
export type ModelCatalogSourcesView = z.infer<typeof ModelCatalogSourcesSchema>;

// ── State (state/logins/models.json) ─────────────────────────────────────────────────────────────────────────────

/** What the last published-catalog check and local-model read left behind. Never a credential. */
export const ModelsStateSchema = z.strictObject({
  format: z.literal(1),
  published: z
    .strictObject({
      version: z.number().int().nonnegative(),
      fetchedAt: InstantSchema,
      checkedAt: InstantSchema,
      catalog: z.unknown(),
    })
    .optional(),
  local: LocalModelsSchema.optional(),
});
export type ModelsState = z.infer<typeof ModelsStateSchema>;

// ── State (state/logins/passive-assignments.json) ────────────────────────────────────────────────────────────────

/**
 * Which login Logins last saw each Codex ferret on, and since when: the instant a reading of that ferret's rollout
 * starts to be that login's. Ids only; never a credential.
 */
export const PassiveAssignmentsStateSchema = z.strictObject({
  format: z.literal(1),
  ferrets: z.record(NonEmpty, z.strictObject({ login: NonEmpty, since: z.number().int().nonnegative() })),
});
export type PassiveAssignmentsState = z.infer<typeof PassiveAssignmentsStateSchema>;

// ── State (state/logins/quota-history.json) and the answer of GET /v1/logins/burn ───────────────────────────────────

/**
 * What the daemon keeps of each login's WEEK so the Status page can say how fast it is spent: one row per change,
 * `[when it was read, percent of the week used, when the week renews (0 = not said)]`, newest last. Login ids, instants and
 * percentages only; bounded per login in time, in count and in spacing (`quota-history.ts`).
 */
export const QuotaHistoryStateSchema = z.strictObject({
  format: z.literal(1),
  logins: z.record(
    NonEmpty,
    z
      .array(z.tuple([z.number().int().nonnegative(), z.number().min(0).max(100), z.number().int().nonnegative()]))
      .max(2000),
  ),
});
export type QuotaHistoryState = z.infer<typeof QuotaHistoryStateSchema>;

// ── State (state/logins/record.json): the last free read of each login ──────────────────────────────────────────────

/** One window of the last reading: percent used and when it resets (epoch milliseconds), each only where the maker said it. */
const RecordWindowSchema = z.strictObject({
  usedPercent: z.number().min(0).max(100).optional(),
  resetAt: z.number().int().nonnegative().optional(),
});

/**
 * What Logins keeps of the LAST FREE READ of each login it holds (`store: ferretry`), so a restart of the daemon does not empty
 * the numbers: per login the two windows, when it was read and by what (`readBy`: the maker's own usage answer). Login ids,
 * percentages and instants only — never a key, a digest of one, or an address. Written by Logins alone; a login of the
 * person's own terminal is not in it. A file that cannot be read reads as "never read", and the next read replaces it.
 */
export const LoginRecordStateSchema = z.strictObject({
  format: z.literal(1),
  logins: z.record(
    NonEmpty,
    z.strictObject({
      readAt: z.number().int().nonnegative(),
      readBy: z.enum(['anthropic-usage', 'codex-usage']),
      fiveHour: RecordWindowSchema.optional(),
      weekly: RecordWindowSchema.optional(),
    }),
  ),
});
export type LoginRecordState = z.infer<typeof LoginRecordStateSchema>;

/**
 * `GET /v1/logins/burn`: per maker, the climbs of its logins' weeks of the last 15 days weighed to ONE Ultra week (points x the
 * login's size in credits / 10; a credit is a week of a 20-dollar plan, the same at both makers: Claude Pro, Codex Plus), and, in a unit of their own, the climbs of the logins
 * whose size is not known (named, never guessed: percent of each one's own week). The viewer's quarter hours, hours and days are drawn from these by the viewer, in the viewer's own zone.
 */
export const LoginBurnSchema = z.strictObject({
  format: z.literal(1),
  makers: z
    .array(
      z.strictObject({
        /** The page's own kind of block (claude, chatgpt), from the same rule the page counts by. */
        kind: NonEmpty,
        rises: z
          .array(z.strictObject({ at: z.number().int().nonnegative(), points: z.number().positive() }))
          .max(20_000)
          .readonly(),
        /** The logins counted in `rises` (their size is known), named: the page draws credits only where there is one. */
        sized: z.array(NonEmpty).readonly(),
        /** The logins whose size is not known, named; their climbs are in `apart`, never in `rises`. */
        unknownSize: z.array(NonEmpty).readonly(),
        /** The climbs of the logins whose size is not known, in percent of EACH login's own week ("of one week"): never weighed, never guessed. */
        apart: z
          .array(z.strictObject({ at: z.number().int().nonnegative(), points: z.number().positive() }))
          .max(20_000)
          .readonly(),
        /** When this computer first read any of this maker's logins (the earliest kept reading). Before it, nothing was read. */
        since: z.number().int().nonnegative().optional(),
        /** The weeks this maker's counted logins hold, in Ultra weeks (ten credits each): Claude by plan size, Codex by Plus (a tenth each). */
        held: z.number().nonnegative(),
      }),
    )
    .readonly(),
});
export type LoginBurn = z.infer<typeof LoginBurnSchema>;
