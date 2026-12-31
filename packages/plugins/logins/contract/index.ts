/**
 * @ferretry/plugin-logins/contract — wire schemas, port + token, events, state and config declarations, words.
 * Logins are the AI provider sign-ins, keys, proxies and endpoints ferrets spend (§2.3). It takes the five `logins:*`
 * keys from Ferrets; secrets live in the Vault; a harness's own sign-in files are never read.
 */
import {
  defineConfig,
  defineEvent,
  defineHook,
  definePort,
  defineState,
  type LooseningPlace,
  neverLoosens,
  type Word,
} from '@ferretry/kernel/contract';
import type { AuthorizedOutcome, CredentialPlacement, OutboundHttpRequest } from '@ferretry/core-vault/contract';
import type { Result } from '@ferretry/std';
import { z } from 'zod';
import { configDef } from './config-def.ts';
import { modelCatalogLoosens } from './model-loosening.ts';
import type { RenewNowAnswer, RenewNowOptions } from './renew-now.ts';
import { budgetNote, budgetRefusal } from './budget-place.ts';
import { keyRouteSentences } from './key-routes.ts';
import type { ProviderPlan } from './provider-plan.ts';
import type { ModelListView } from './model-list.ts';
import type { StoreKind } from './login-place.ts';
import type { ToolLogin, ToolLoginCredential, ToolLoginSlot } from './tool-logins.ts';
import {
  type EndpointFile,
  EndpointFileSchema,
  type EnvironmentLoginTemplate,
  type LocalModels,
  type LoginBudget,
  type ProviderQuotaReading,
  type LoginFile,
  LoginFileSchema,
  LoginIdSchema,
  LoginEndedReasonSchema,
  type LoginChange,
  type LoginRuntimePreview,
  type LoginChangeOutcome,
  type LoginChangeRefusalCode,
  type LoginChangeView,
  type LoginList,
  type LoginUsage,
  type LoginView,
  type ModelCatalogFile,
  ModelCatalogFileSchema,
  type ModelCatalogRefreshResult,
  type ModelCatalogSourcesView,
  type ModelCatalogsView,
  type ModelPriceCatalog,
  ModelsStateSchema,
  PassiveAssignmentsStateSchema,
  QuotaHistoryStateSchema,
  type ProviderPresetCatalog,
  LOGIN_NAME,
} from './wire.ts';
import { type AutoMoveAnswers, allowsAutoMove, type JobsUnderMoves } from './auto-move.ts';

export * from './email-door.ts';
export * from './login-names.ts';
export * from './offered-for.ts';
export * from './login-need.ts';
export * from './quota-notes.ts';
export * from './maker-address.ts';
export * from './maker-hosts.ts';
export * from './login-place.ts';
export * from './resting-halves.ts';
export { OWN_KEY_VARIABLES } from './own-key-tools.ts';
export * from './half-setup.ts';
export * from './read-ago.ts';
export * from './sign-ins-address.ts';
export * from './sign-in-asked.ts';
export * from './harness-programs.ts';
export * from './renewal-sources.ts';
export { type AutoMoveAnswers, allowsAutoMove, type JobsUnderMoves } from './auto-move.ts';
export * from './renewal-wire.ts';
export * from './renew-now.ts';
export * from './renewal-words.ts';
export * from './budget-words.ts';
export * from './budget-place.ts';
export * from './wire.ts';
export { barsOf, barStarts, firstRead, fullDaysUsed } from './quota-burn.ts';
export * from './quota-credits.ts';
export * from './copilot-provider.ts';
export * from './opencode-provider.ts';
export * from './plan-rules.ts';
export * from './codex-provider.ts';
export { keyRouteSentences } from './key-routes.ts';
export type { ProviderPlan, ProviderWire } from './provider-plan.ts';
export { ModelDiscoverySchema, type ModelDiscovery } from './model-discovery.ts';
export * from './model-list.ts';
export { modelCatalogLoosens } from './model-loosening.ts';
export * from './notices-state.ts';
export * from './slots.ts';
export * from './tool-logins.ts';
export * from './env-import.ts';
export { hasTokenShape, nameLooksLikeKey, storedEnvironmentIssue } from './secret-shape.ts';

/** The five login kinds this plugin takes under Ferrets' `logins` hook (§4.4). */
export const LOGIN_KINDS = ['anthropic', 'openai', 'api-key', 'proxy', 'endpoint'] as const;
export type LoginKind = (typeof LOGIN_KINDS)[number];

/** Words (§1): the glossary entries this plugin owns. */
export const LOGINS_WORDS: readonly Word[] = [
  { word: 'login', means: 'an AI provider sign-in or key a ferret spends', insteadOf: ['AI login', 'credential'] },
  { word: 'provider', means: 'the company or server behind a login', insteadOf: ['vendor'] },
  { word: 'model', means: 'which AI model a ferret uses' },
];

// ─── port ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What others read about logins: Runtimes (which login a runtime spends), Usage (budgets and quota per login),
 * Onboarding (is anything signed in), the app. Writing a login is a config file (the kernel's config layer), a route
 * here, or {@link LoginChangesApi}. No method returns an access token, a refresh token or a digest of one.
 */
export interface LoginsApi {
  /** Every login on this machine, with status, usage, budget and what signing out would do. */
  list(): Promise<LoginList>;
  get(id: z.output<typeof LoginIdSchema>): Promise<LoginView | undefined>;
  /** Launch compatibility from parsed configuration ONLY, before any status, store or credential read. */
  launchRefusal(id: string, harness: string): Promise<string | undefined>;
  /**
   * The variable TEMPLATES of every environment login, read live from each login's own file: plain values and
   * `${secret:NAME}` references as written, never a secret's value (the file schema refuses a raw one) and never the
   * file's text. Runtimes builds a runtime's home from it; a login that is not an environment login has none. Nothing is
   * kept between calls.
   */
  environmentTemplates(): Promise<readonly EnvironmentLoginTemplate[]>;
  /**
   * Where each Ferretry-kept login is stored, for a runtime wrapper a PERSON runs (a ferret gets the same through its
   * launch hook). Names a store, never a credential value. Read live, kept nowhere. Only a Ferretry-kept login is listed:
   * a Claude login by its secure-storage variable, a Codex login by the sign-in FILE its runtime home links its `auth.json` to
   * (`signInFile`); a host-kept or environment login has no store of Ferretry's to name. A ferret gets its Codex sign-in through
   * the kernel (`RootHandle.linkCredential`, single use); a runtime wrapper a person runs links the file itself.
   */
  launchStores(): Promise<readonly LoginLaunchStore[]>;
  /** The address of each signed-in login that names one, by login id, read live from its own file. A harness sends that sign-in there. */
  signInAddresses(): Promise<Readonly<Record<string, string>>>;
  /**
   * What the store of each signed-in login holds, by login id, read at the call: ONE WORD and nothing else. A launch and the publish of a
   * runtime ask it, because a login with a key may go to the address of a profile and an account may not (`login-place.ts`).
   */
  signInKinds(): Promise<Readonly<Record<string, StoreKind>>>;
  /**
   * What the built-in agent (`ferretry-free` / `ferretry-strict`) is launched with for this login: the wire it speaks and the
   * NAMES of the variables that hold the key and the base URL, read from the login's own file and preset halves. Never a value
   * (the values reach the agent's process through the Vault's child environment). A login it cannot plan — a Claude Pro/Max or
   * ChatGPT sign-in, a cloud credential, a login with no key variable, no such login — answers one sentence instead.
   */
  providerPlan(id: string): Promise<Result<ProviderPlan, string>>;
  /**
   * Renews one login NOW, for a caller that saw it fail (Warden's stray-login catcher): skips the due time and the back-off once
   * per login per ten minutes, and keeps every other safety the refresher has (a store Ferretry keeps, the refresh and launch
   * leases, two refreshes at once, one at a time per login). A Codex login (single-use refresh token) is refused while any ferret
   * other than `options.reporter` is on it, or the roster cannot be read; Claude has no refresh without a person, so it answers
   * `needs_you` and marks the renewal record only. Runs to its end (the caller awaits it). Answers one closed word, never a token
   * or harness output; never throws for a refusal.
   */
  renewNow(id: string, options: RenewNowOptions): Promise<RenewNowAnswer>;
  /**
   * Reads these logins' usage NOW, once, for a caller that is about to move a ferret to one of them (Warden: a ferret stands near its
   * limit and the number of its targets is too old). The free usage read only, at most once a minute for each login, never a token
   * refresh, and nothing kept but the number. The terminal's own sign-in (`store: host`) is never read by it. Never throws: a login
   * that is not here, or whose read fails, keeps its last known number. Absent: a build without it, and the numbers stay as they were.
   */
  observeForMove?(ids: readonly string[]): Promise<void>;
  /**
   * One OWN ACCOUNT of a tool that signs in by itself (`contract/tool-logins.ts`), read from its file at the call. Such an account is in no
   * other answer of this port: {@link list} and {@link get} never name one. Absent: a build without them.
   */
  toolLogin?(id: string): ToolLogin | undefined;
  /** Every own account here, by id: for the choice at a runtime, never for a choice nobody made. */
  toolLogins?(): readonly ToolLogin[];
  /**
   * The empty slots a copy of a setup from `from` names: each one whose name is free here is made. Answers the ones that were made.
   */
  adoptToolLogins?(slots: readonly ToolLoginSlot[], from: string): Promise<readonly string[]>;
  /** What the tool last said of the account, nothing run for this answer. A start asks the tool itself. */
  toolLoginSaid?(id: string): 'yes' | 'no' | 'unknown';
  /** Why no ferret of `tool` may start on that account (gone, switched off, not on this computer), in one sentence; nothing is run. */
  toolLoginRefusal?(id: string, tool: string): string | undefined;
  /**
   * THE DOOR TO ITS SIGN-IN, handed out per asking plugin: its file (and its lock) as the kernel lends them (`RootHandle.linkCredential`, once),
   * to the plugin of the very tool the account belongs to and to nobody else. It says nowhere where the file is. Judged at every call: a link,
   * or a file with a second name, is refused by the account's name.
   */
  toolLoginCredential?(id: string): Promise<ToolLoginCredential>;
  /** What was said about the automatic moves of each allowed login, and from when one nobody answered for may be moved (Warden). Read live. */
  autoMoveAnswers(): Promise<AutoMoveAnswers>;
  /**
   * Handed over once, by the plugin that moves ferrets (Warden): how to ask it what the settings say of background jobs in the way of an
   * automatic move. The one quiet line about those moves then says it too (`docs/auto-moves.md`), and {@link AutoMoveAnswers.jobsFrom} counts
   * from it. Logins cannot see that plugin, so it asks nobody itself; no answer: the owner need not hear of them; one that fails says nothing yet.
   */
  jobsUnderMoves?(ask: () => Promise<JobsUnderMoves | undefined>): void;
  /** The login's rate-limit windows and provider quota, as last read. Never reads on an idle timer. */
  quota(id: z.output<typeof LoginIdSchema>): Promise<LoginUsage | undefined>;
  /** The provider presets this machine offers (`endpoints/*.yaml` and the built-in catalogue). */
  presets(): Promise<ProviderPresetCatalog>;
  /** The model catalogs in effect and the state of the published catalog. */
  models(): Promise<ModelCatalogsView>;
  /**
   * The catalogs in effect with every stated list price WHOLE (cache and reasoning rates, source, day) and Claude Code's
   * tier pins: what Usage prices a session from. Public catalog data only; no login, key or credential is in it.
   */
  modelPrices(): Promise<readonly ModelPriceCatalog[]>;
  /**
   * The catalogs in effect WHOLE, the preset slice that names each login's catalog, and what the last read of a local
   * server found: what Runtimes derives each runtime's models from. Public catalog data only; no login, key or value.
   */
  modelSources(): Promise<ModelCatalogSourcesView>;
  /**
   * The live model list each login last read from its provider, by login id (ids only; see `model-list.ts`). Held lists
   * only: no network, no refresh. A login with none is absent.
   */
  modelLists(): Promise<Readonly<Record<string, ModelListView>>>;
  /**
   * Puts ONE login's own key on ONE request to a host it names, and returns only what came back (Usage's quota read).
   * The caller names the LOGIN and the variable that carries its key, never a secret: Logins resolves the secret from
   * that login's own record, so the only secrets reachable are the ones an owner-written login names, and the Vault
   * holds Logins to its own manifest's hosts. A login that is not an environment login, a variable that is not a single
   * `${secret:NAME}`, or a host outside the Vault's allowance is `refused`.
   */
  authorizeFetch(
    loginId: z.output<typeof LoginIdSchema>,
    variable: string,
    hostAllowlist: readonly string[],
    request: OutboundHttpRequest,
    placement?: CredentialPlacement,
  ): Promise<AuthorizedOutcome>;
}
/**
 * How one login's store takes part in a runtime's launch (`LoginsApi.launchStores`). A path here names a store, never a
 * credential; Logins is the only plugin that spells it.
 */
export interface LoginLaunchStore {
  readonly id: string;
  /** The variables a runtime on this login exports: a Claude login's one secure-storage variable (empty for a host-kept one). */
  readonly variables: Readonly<Record<string, string>>;
  /**
   * A Codex login's sign-in file: where Logins keeps its `auth.json`. A runtime wrapper links the runtime home's `auth.json` to
   * it (never reading or copying it), so Codex signs in and renews through the one file. Absent for a Claude login.
   */
  readonly signInFile?: string;
  /**
   * A Claude login's organisation type as its own account file records it (`oauthAccount.organizationType`, e.g.
   * `claude_max`, `claude_team`, `claude_enterprise`): the one non-secret field Runtimes reads to decide whether the
   * Claude channel is on by default. Absent when the file names none, cannot be read, or the login is not a Claude one.
   * Nothing else of the file, and no token, is read or passed on.
   */
  readonly organizationType?: string;
}
export const LoginsPort = definePort<LoginsApi>('logins');

/**
 * Writing logins: the reviewed change path (`stage` then `apply`) that the `/v1/logins/changes` routes also use. It is
 * a port of its own, needed only by Runtimes (which stages a login change for a person who asked through its fleet
 * routes), so a plugin that merely READS logins (Usage, Onboarding, the app) holds no way to write one. The port carries
 * no caller; the routes stay the admitted door for a person.
 *
 * The same service sits behind both doors: the same refusals (a {@link LoginChangeError}), the same held review, the
 * same events. A removal is refused while a runtime still uses the login, whichever door asked (`logins.used-by`).
 */
export interface LoginChangesApi {
  /**
   * Hold a change and say what applying it does. `usersMovedFirst` names runtimes the caller will move off the login
   * (or remove) BEFORE it applies this removal: they are not counted as users here. It exists only on this in-process
   * port, never on the wire, so the route cannot be asked to skip the check. A change that carries them is applied only
   * through this port: the route refuses it.
   */
  stage(change: LoginChange, options?: { readonly usersMovedFirst?: readonly string[] }): Promise<LoginChangeView>;
  /**
   * Run exactly what was held. A removal asks `logins.used-by` again and counts EVERY runtime it names, including any
   * given as `usersMovedFirst` at stage: by now the move has landed, so a runtime still on the login refuses it.
   */
  apply(id: string): Promise<LoginChangeOutcome>;
  /** Forget a held change that must not be applied any more (its caller's move landed but its removal cannot). */
  discard(id: string): Promise<void>;
}
export const LoginChangesPort = definePort<LoginChangesApi>('logins.changes');

/** What Logins asks the plugin that owns runtimes: which runtimes use a login. Names only. */
export interface LoginUsers {
  /** The runtimes that launch on this login, by name. Throws when the answer is not known. */
  of(loginId: string): Promise<readonly string[]> | readonly string[];
  /**
   * The runtimes to SHOW as using each of these logins, by login id: the same list `fy runtime ls` prints, so a runtime
   * derived from a ready login counts too. It is handed the logins (a derived runtime is a function of them) so it never
   * has to ask Logins for the list it is part of. Display only: a removal asks `of`, since a derived runtime goes away
   * with its login and must not block its removal. Absent: `of`.
   */
  listed?(logins: readonly LoginView[]): Promise<Readonly<Record<string, readonly string[]>>>;
  /**
   * Which of these runtime names are derived (no runtime file holds the name: Runtimes made it from a ready login), so a
   * surface can say "made automatically". The same rule `resolve` uses, read here so it has no second source. Absent: none.
   */
  derivedAmong?(names: readonly string[]): readonly string[];
  /**
   * The runtimes on the login as this change would leave them, each with whether it can launch then and why not. A
   * preview only: nothing is written. Absent, or throwing, the change's preview names the runtimes without a status.
   */
  after?(change: LoginChange): Promise<readonly LoginRuntimePreview[]> | readonly LoginRuntimePreview[];
}

/**
 * `logins.used-by:<key>`: offered by Logins, provided by Runtimes (which knows what launches on a login). Logins
 * cannot see runtimes, so a removal asks here. With no provider, or one that throws, a removal FAILS CLOSED: Ferretry
 * does not remove what it cannot prove nothing uses.
 */
export const LoginsUsedBy = defineHook('logins.used-by', {
  mode: 'provide',
  key: z.literal('runtimes'),
  value: z.custom<LoginUsers>(),
  takers: ['runtimes'],
});

/** What Logins asks the plugin that measures spend: where a login stands against its budget. */
export interface LoginBudgets {
  /** The standing of one login, or `undefined` when it has no budget. Synchronous: Usage keeps it in memory. */
  view(loginId: string): LoginBudget | undefined;
  /**
   * Whether a budget or limit names this login, measured or not; `undefined` when that cannot be told now (a file that does not check
   * or waits for the owner). Whoever takes a login away without asking needs a plain `false`. Absent: cannot be told.
   */
  names?(loginId: string): boolean | undefined;
}

/**
 * `logins.budget:<key>`: offered by Logins, provided by Usage (which owns the budgets and meters the spend). Logins
 * cannot see Usage (Usage needs Logins), so the list and the check ask here for the line they show. With no provider
 * a login shows no budget line, as a machine with no budgets does.
 */
export const LoginsBudget = defineHook('logins.budget', {
  mode: 'provide',
  key: z.literal('usage'),
  value: z.custom<LoginBudgets>(),
  takers: ['usage'],
});

/** What Logins asks the plugin that reads provider quotas: an environment login's last reading, and a look at them now. */
export interface LoginQuotas {
  /** The last reading of one login, or `undefined` when nobody has watched it yet. A cache read: never asks a provider. */
  peek(loginId: string): ProviderQuotaReading | undefined;
  /** Reads the quotas that are due (at most once a minute each); resolves when they have been read. */
  watch(): Promise<void>;
}

/**
 * `logins.quota:<key>`: offered by Logins, provided by Usage (which reads provider quotas, docs/provider-quotas.md).
 * Logins cannot see Usage (Usage needs Logins), so the login list asks here for an environment login's reading — the
 * windows, the balance, or "Usage unknown" with its reason. With no provider a login shows no quota reading.
 */
export const LoginsQuota = defineHook('logins.quota', {
  mode: 'provide',
  key: z.literal('usage'),
  value: z.custom<LoginQuotas>(),
  takers: ['usage'],
});

/** A change refused, in the transport's taxonomy: a code a client branches on and a sentence for the person. */
export class LoginChangeError extends Error {
  constructor(
    readonly code: LoginChangeRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = 'LoginChangeError';
  }
}

/** Read models others and the app may call (`manifest.data.readModels`). */
export const LOGINS_READ_MODELS = [
  'list',
  'get',
  'quota',
  'presets',
  'models',
  'modelPrices',
  'modelSources',
  'environmentTemplates',
] as const;

// ─── events ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A sign-in finished (after the harness wrote its own store). Names the login, never a token or code. */
export const LoginSignedIn = defineEvent('logins.signed-in', z.strictObject({ loginId: LoginIdSchema }));

/** A login was added, removed, edited, signed out, switched on or off, or its status changed. */
export const LoginChanged = defineEvent(
  'logins.changed',
  z.strictObject({
    loginId: LoginIdSchema,
    change: z.enum(['added', 'removed', 'edited', 'signed-out', 'enabled', 'disabled', 'status']),
  }),
);

/** The model catalogs in effect changed (a published catalog was taken, or the local models were read). */
export const ModelsChanged = defineEvent('logins.models-changed', z.strictObject({}));

// ─── state (§9.2) ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A harness's own sign-in files, one folder per login. Ferretry links and points at them; it never opens one (the
 * property that keeps a login out of reach of a plugin).
 */
export const LOGINS_CREDENTIALS = defineState({
  name: 'credentials',
  path: 'credentials/*',
  store: 'opaque',
  format: 1,
});

export const LOGINS_MODELS = defineState({
  name: 'models',
  path: 'models.json',
  store: 'json',
  format: 1,
  schema: ModelsStateSchema,
});

/** Which login each Codex ferret was last seen on, and since when (the passive usage reading's attribution). */
export const LOGINS_PASSIVE_ASSIGNMENTS = defineState({
  name: 'passive-assignments',
  path: 'passive-assignments.json',
  store: 'json',
  format: 1,
  schema: PassiveAssignmentsStateSchema,
});

/** What the daemon keeps of each login's week so the Status page can say how fast it is spent (ids, instants and percentages only). */
export const LOGINS_QUOTA_HISTORY = defineState({
  name: 'quota-history',
  path: 'quota-history.json',
  store: 'json',
  format: 1,
  onDamaged: {
    narrower: 'a damaged history reads as none held, so the spending bars start again; the next write replaces it',
  },
  schema: QuotaHistoryStateSchema,
});

/**
 * What the login health job last found for each login (`state/logins/health.json`): its sign-in COUNTER, whether it was last
 * read alive, the ended level while it holds, and the last renew-now admission. Ids, counters, words and instants only —
 * no token, digest or path.
 */
export const LoginHealthStateSchema = z.strictObject({
  format: z.literal(1),
  logins: z.record(
    z.string().min(1),
    z.strictObject({
      signIn: z.number().int().nonnegative(),
      alive: z.boolean(),
      /** Epoch milliseconds of the last admitted renew-now skip; survives daemon restarts. */
      renewNowAt: z.number().int().nonnegative().optional(),
      ended: z
        .strictObject({
          signIn: z.number().int().nonnegative(),
          reason: LoginEndedReasonSchema,
          /** Epoch milliseconds the end was first seen. */
          since: z.number().int().nonnegative(),
        })
        .optional(),
    }),
  ),
});
export type LoginHealthState = z.infer<typeof LoginHealthStateSchema>;

export const LOGINS_HEALTH = defineState({
  name: 'health',
  path: 'health.json',
  store: 'json',
  format: 1,
  schema: LoginHealthStateSchema,
});

// ─── config (§9.2, §7.2) ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a login file loosens: the mark "allowed for automatic moves", and the whole file going away. Its `budget` is no part of it:
 * nothing measures a limit written in a login file (Usage reads config/usage.yaml only), so taking one out or raising it loosens
 * nothing. The budgets in config/usage.yaml count by login id, and the file cannot see them, so EVERY removal waits: with the login
 * gone its name is nobody's, and a runtime of that name could be put on another login without a word. The login's id is the file
 * name; the sentence names it through `id` (`login "work"`, or "this login" where the name is not known).
 */
export function loginLoosening(
  id: string | undefined,
  before: Pick<LoginFile, 'budget' | 'allowAutoMove'> | undefined,
  after: Pick<LoginFile, 'budget' | 'allowAutoMove'> | undefined,
): readonly string[] {
  const who = id === undefined ? 'this login' : `login "${id}"`;
  // A login is allowed for automatic moves until the owner takes it out (`false`). Letting it in again (`true`, or the key gone) widens what the
  // Warden does on its own and waits for the owner. So does a yes in words where none was, in a NEW file too: it counts at once, before the hour after
  // the notice is over, and lets a ferret go to a login with another address. Taking one out only tightens.
  const saysYes = after?.allowAutoMove === true && before?.allowAutoMove !== true;
  const letInAgain = before !== undefined && after !== undefined && !allowsAutoMove(before) && allowsAutoMove(after);
  const marked =
    saysYes || letInAgain
      ? [`${who} is allowed for automatic moves (the Warden may move ferrets to and from it by itself)`]
      : [];
  const removed =
    before !== undefined && after === undefined
      ? [`${who} is removed, which may leave a budget that counts and stops it`, 'it stays in effect until you say yes']
      : [];
  return [...marked, ...removed];
}

/**
 * The `loosens` of the collection: the file's name is the login's id. It holds the mark "allowed for automatic moves", the whole file
 * going away (`loginLoosening`) AND every edit that would send the login's key somewhere it did not go before (`keyRouteSentences`),
 * in the same words (`login "work"`, or "this login" where the name is not known). A removal says nothing in the second rule, so nobody is
 * asked twice; a NEW file asks nothing in it either, which is why the removal above is held.
 */
export const loginFileLoosens = (
  before: LoginFile | undefined,
  after: LoginFile | undefined,
  place?: LooseningPlace,
): readonly string[] => [
  ...loginLoosening(place?.name, before, after),
  ...keyRouteSentences(place?.name === undefined ? 'this login' : `login "${place.name}"`, before, after),
];

/** `config/logins/<id>.yaml`. `configure`-axis: a remote editor needs `fleet.configure`. */
export const LOGINS_CONFIG = configDef(
  defineConfig<LoginFile>({
    collection: 'logins',
    name: LOGIN_NAME,
    schema: LoginFileSchema,
    axis: 'configure',
    loosens: loginFileLoosens,
    // A limit written in a login file is measured by nobody (Usage reads config/usage.yaml only): a new one is refused, an old one warns.
    refuses: (before, after, name) => budgetRefusal(before, after, name),
    notes: (written, name) => budgetNote(written, name),
    // A login record names the secret its key is made from: the one def whose `${secret:NAME}` counts as Logins' own.
    credentialRecords: true,
  }),
);

/** `config/endpoints/<id>.yaml`: provider presets as data. A preset is a template; editing one changes no login. */
export const ENDPOINTS_CONFIG = configDef(
  defineConfig({
    collection: 'endpoints',
    name: LOGIN_NAME,
    schema: EndpointFileSchema,
    axis: 'configure',
    loosens: neverLoosens,
  }),
);

/** `config/models/<name>.yaml`: model catalogs. A catalog says which model suits which work; it widens nothing, except an `ownContext` raised above the list (`modelCatalogLoosens`). */
export const MODELS_CONFIG = configDef(
  defineConfig({
    collection: 'models',
    name: LOGIN_NAME,
    schema: ModelCatalogFileSchema,
    axis: 'configure',
    loosens: modelCatalogLoosens,
  }),
);

// ─── audit kinds this plugin records (Gate's log; names are today's events) ─────────────────────────────────────────

/** Today's `fleet.configured` (`detail.action`) and `secrets.used` (`login-test`) events. Names and ids only. */
export const LOGINS_AUDIT = {
  signIn: 'fleet.configured:sign-in',
  signInAnswer: 'fleet.configured:sign-in-answer',
  signInCancel: 'fleet.configured:sign-in-cancel',
  loginTest: 'secrets.used:login-test',
  changeStage: 'fleet.configured:propose',
  changeApply: 'fleet.configured:apply',
  changeDiscard: 'fleet.configured:discard',
  tokenStart: 'fleet.configured:token-start',
  tokenCode: 'fleet.configured:token-code',
  toolLoginAdd: 'fleet.configured:tool-login-add',
  toolLoginEdit: 'fleet.configured:tool-login-edit',
  toolLoginRemove: 'fleet.configured:tool-login-remove',
} as const;

export type { EndpointFile, LocalModels, ModelCatalogFile, ModelCatalogRefreshResult };
export * from './login-way.ts';
export { ENDED_BLOCKING_URGENCY, ENDED_QUIET_URGENCY } from './ended-urgency.ts';
