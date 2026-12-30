/**
 * @ferretry/plugin-logins/contract/testing — the fake and the conformance suite (§7.8). The real implementation and
 * the fake pass the same suite.
 */
import type { AuthorizedOutcome } from '@ferretry/core-vault/contract';
import { err, instantFromEpochMs, ok, type Result } from '@ferretry/std';
import {
  type EnvironmentLoginTemplate,
  type LoginChange,
  type LoginChangesApi,
  type LoginChangeError,
  type LoginChangeOutcome,
  type LoginChangeView,
  type LoginEnvImportApi,
  type LoginEnvImportOutcome,
  type LoginEnvImportRequest,
  type LoginId,
  type LoginLaunchStore,
  type LoginList,
  LoginListSchema,
  type LoginsApi,
  LoginUsageSchema,
  type LoginView,
  LoginViewSchema,
  type ModelCatalogSourcesView,
  ModelCatalogSourcesSchema,
  ModelCatalogsViewSchema,
  type ModelPriceCatalog,
  ProviderPresetCatalogSchema,
  type RenewNowAnswer,
  RenewNowAnswerSchema,
  type StoreKind,
} from '../index.ts';
import type { ProviderPlan } from '../provider-plan.ts';
import realProviderPresets from './provider-presets.json';
import shippedModelCatalogs from './shipped-model-catalogs.json';

/**
 * THE one copy of the real provider catalog: what `ProviderPresetService.catalog()` answers over the shipped built-in
 * presets, whole, so other packages' tests (Onboarding's picker, the app's first-run fake daemon) draw the same rows the
 * wire carries. It is held to the service by `tests/unit/provider-probe/real-presets.test.ts`: change a built-in preset and
 * that test goes red until this file is regenerated from the service.
 */
export const REAL_PROVIDER_PRESET_CATALOG = ProviderPresetCatalogSchema.parse(realProviderPresets);

/** A signed-in `host` login with no usage measured: the smallest honest row. */
export function sampleLogin(id: string, overrides: Partial<LoginView> = {}): LoginView {
  return LoginViewSchema.parse({
    id,
    harness: 'claude-code',
    harnesses: ['claude-code'],
    store: 'host',
    needsLabel: false,
    sharedWithTerminal: true,
    status: {
      word: 'ready',
      label: 'Ready',
      reason: 'access_current',
      explanation: 'The access token is current.',
      lastCheckInconclusive: false,
    },
    usage: { fiveHour: {}, weekly: {} },
    usedBy: [],
    signIn: { available: false, reason: 'already signed in' },
    checkNow: { available: true },
    signOut: { available: true, sentence: 'Sign out of this login?', runtimesAffected: 0, signsOutTerminal: true },
    ...overrides,
  });
}

export interface FakeLogins extends LoginsApi {
  /** What `providerPlan` answers for one login (default: no such login). Names only, never a value. */
  setProviderPlan(id: string, plan: Result<ProviderPlan, string>): void;
  setLogins(logins: readonly LoginView[]): void;
  /** What `environmentTemplates` answers (default none): variable templates, never a secret's value. */
  setTemplates(templates: readonly EnvironmentLoginTemplate[]): void;
  /** What `launchStores` answers (default none): a login's store variable, never a value. */
  setLaunchStores(stores: readonly LoginLaunchStore[]): void;
  /** What `signInKinds` answers for a login (default: `account` for every one that is signed in). */
  setSignInKinds(kinds: Readonly<Record<string, StoreKind>>): void;
  /** What `modelPrices` answers (default none): the catalogs' list prices, public data. */
  setModelPrices(catalogs: readonly ModelPriceCatalog[]): void;
  /** What `modelSources` answers (default none): the catalogs and preset slice Runtimes derives models from. */
  setModelSources(sources: ModelCatalogSourcesView): void;
  /** What `renewNow` answers for a login that exists (default `no_change`); an unknown login is always `refused` / `unknown_login`. */
  answerRenewNow(answer: RenewNowAnswer): void;
  /** Every `renewNow` asked, as asked (a login id and the reporting ferret; never a token). */
  readonly renewals: { readonly loginId: string; readonly reporter: string }[];
  /** Every `authorizeFetch` asked, as asked (a login, a variable, hosts; never a secret). */
  readonly spends: { readonly loginId: string; readonly variable: string; readonly hosts: readonly string[] }[];
  /** What `authorizeFetch` answers next (default `refused`). */
  answerSpend(outcome: AuthorizedOutcome): void;
}

/** The change path as a fake: it records what was staged and applied, and refuses on request. */
export interface FakeLoginChanges extends LoginChangesApi {
  /** Every change staged through `changes.stage`, in order. */
  readonly staged: readonly LoginChange[];
  /** Every id applied through `changes.apply`, in order. */
  readonly applied: readonly string[];
  /** What the next `apply` answers (default: applied). */
  setOutcome(outcome: LoginChangeOutcome): void;
  /** Refuse the next `stage` (or every one, until cleared with `undefined`) the way the real service does. */
  refuseStage(error: LoginChangeError | undefined): void;
  refuseApply(error: LoginChangeError | undefined): void;
  /** The `usersMovedFirst` of every `stage`, in order. */
  readonly movedFirst: readonly (readonly string[])[];
  /** Every id discarded, in order. */
  readonly discarded: readonly string[];
}

const FAKE_EXPIRY = instantFromEpochMs(4_070_908_800_000);

export function fakeLoginChanges(): FakeLoginChanges {
  const staged: LoginChange[] = [];
  const movedFirst: (readonly string[])[] = [];
  const applied: string[] = [];
  const discarded: string[] = [];
  let outcome: LoginChangeOutcome = { outcome: 'applied' };
  let stageRefusal: LoginChangeError | undefined;
  let applyRefusal: LoginChangeError | undefined;
  return {
    staged,
    applied,
    movedFirst,
    discarded,
    setOutcome: next => {
      outcome = next;
    },
    refuseStage: error => {
      stageRefusal = error;
    },
    refuseApply: error => {
      applyRefusal = error;
    },
    stage: async (change, options) => {
      if (stageRefusal !== undefined) throw stageRefusal;
      staged.push(change);
      movedFirst.push(options?.usersMovedFirst ?? []);
      return {
        id: `change-${String(staged.length)}`,
        change,
        summary: `fake ${change.kind} ${change.id}`,
        consequences: [],
        expiresAt: FAKE_EXPIRY,
        state: 'pending',
      } satisfies LoginChangeView;
    },
    apply: async id => {
      if (applyRefusal !== undefined) throw applyRefusal;
      applied.push(id);
      return outcome;
    },
    discard: async id => {
      discarded.push(id);
    },
  };
}

export function fakeLogins(initial: readonly LoginView[] = []): FakeLogins {
  let logins = [...initial];
  let templates: readonly EnvironmentLoginTemplate[] = [];
  let launchStores: readonly LoginLaunchStore[] = [];
  let signInKinds: Readonly<Record<string, StoreKind>> = {};
  let prices: readonly ModelPriceCatalog[] = [];
  let sources: ModelCatalogSourcesView = ModelCatalogSourcesSchema.parse({ catalogs: {}, presets: [] });
  let spendAnswer: AuthorizedOutcome = { kind: 'refused' };
  let renewAnswer: RenewNowAnswer = { outcome: 'no_change' };
  const renewals: FakeLogins['renewals'] = [];
  const plans = new Map<string, Result<ProviderPlan, string>>();
  const spends: FakeLogins['spends'] = [];
  const list = (): LoginList => LoginListSchema.parse({ format: 1, machine: 'fake', logins });
  return {
    list: async () => list(),
    launchRefusal: async (id, harness) =>
      harness === 'opencode' && logins.find(login => login.id === id)?.store !== 'environment'
        ? 'OpenCode refuses subscription sign-ins, including Anthropic Claude subscriptions; choose an API key or endpoint login'
        : (harness === 'ferretry-free' || harness === 'ferretry-strict') &&
            logins.find(login => login.id === id)?.store !== 'environment'
          ? 'The built-in agent spends API keys, proxies and endpoints only; pick an API key or another login.'
          : undefined,
    providerPlan: async id => plans.get(id) ?? err(`there is no login named ${id} the built-in agent can spend`),
    get: async id => logins.find(login => login.id === id),
    quota: async id => logins.find(login => login.id === id)?.usage,
    autoMoveAnswers: async () => ({
      logins: Object.fromEntries(
        logins.flatMap(login => (login.allowAutoMove === true ? [[login.id, 'yes'] as const] : [])),
      ),
      addresses: Object.fromEntries(logins.map(login => [login.id, login.goesTo?.address ?? ''])),
    }),
    renewNow: async (id, options) => {
      renewals.push({ loginId: id, reporter: options.reporter });
      return logins.some(login => login.id === id) ? renewAnswer : { outcome: 'refused', why: 'unknown_login' };
    },
    renewals,
    answerRenewNow: answer => {
      renewAnswer = answer;
    },
    environmentTemplates: async () => templates,
    launchStores: async () => launchStores,
    signInKinds: async () => ({
      ...Object.fromEntries(
        logins.flatMap(login => (login.store === 'environment' ? [] : [[login.id, 'account'] as const])),
      ),
      ...signInKinds,
    }),
    signInAddresses: async () =>
      Object.fromEntries(
        logins.flatMap(login => (login.goesTo?.address === undefined ? [] : [[login.id, login.goesTo.address]])),
      ),
    presets: async () => ProviderPresetCatalogSchema.parse({ presets: [] }),
    models: async () =>
      ModelCatalogsViewSchema.parse({ published: { origin: 'https://example.invalid', enabled: false }, catalogs: [] }),
    modelPrices: async () => prices,
    modelSources: async () => sources,
    modelLists: async () => ({}),
    authorizeFetch: async (loginId, variable, hosts) => {
      spends.push({ loginId, variable, hosts });
      return spendAnswer;
    },
    spends,
    answerSpend: outcome => {
      spendAnswer = outcome;
    },
    setLogins: next => {
      logins = [...next];
    },
    setProviderPlan: (id, plan) => {
      plans.set(id, plan);
    },
    setModelSources: next => {
      sources = next;
    },
    setModelPrices: next => {
      prices = [...next];
    },
    setTemplates: next => {
      templates = [...next];
    },
    setSignInKinds: next => {
      signInKinds = { ...next };
    },
    setLaunchStores: next => {
      launchStores = [...next];
    },
  };
}

/** What every implementation of `LoginsApi` must satisfy. Failures come back as sentences so any runner can report them. */
export async function loginsConformance(make: () => LoginsApi): Promise<Result<true, readonly string[]>> {
  const failures: string[] = [];
  const api = make();
  const list = await api.list();
  if (!LoginListSchema.safeParse(list).success) failures.push('list() returns a LoginList');
  for (const login of list.logins) {
    const got = await api.get(login.id);
    if (got?.id !== login.id) failures.push(`get(${login.id}) finds a listed login`);
    const usage = await api.quota(login.id);
    if (usage !== undefined && !LoginUsageSchema.safeParse(usage).success)
      failures.push('quota() returns a LoginUsage');
    // The wire has no field for a token or a digest: a row that carries one is not a LoginView.
    if (LoginViewSchema.safeParse({ ...login, accessToken: 'x' }).success) failures.push('a row refuses a token field');
  }
  if ((await api.get('no-such-login' as LoginId)) !== undefined)
    failures.push('get() of an unknown login is undefined');
  const unknown = RenewNowAnswerSchema.safeParse(await api.renewNow('no-such-login', { reporter: 'no-such-ferret' }));
  if (!unknown.success || unknown.data.outcome !== 'refused' || unknown.data.why !== 'unknown_login')
    failures.push('renewNow() of an unknown login is refused as unknown_login');
  if (!ProviderPresetCatalogSchema.safeParse(await api.presets()).success) failures.push('presets() returns a catalog');
  if (!ModelCatalogsViewSchema.safeParse(await api.models()).success)
    failures.push('models() returns the catalogs view');
  if (!ModelCatalogSourcesSchema.safeParse(await api.modelSources()).success)
    failures.push('modelSources() returns the catalog sources');
  return failures.length === 0 ? ok(true) : err(failures);
}

/** The setup import's door into a login's environment as a fake: it records what it is asked and answers `unchanged`. */
export interface FakeLoginEnvImport extends LoginEnvImportApi {
  readonly asked: LoginEnvImportRequest[];
  /** What the next imports answer (default: unchanged). */
  setOutcome(outcome: LoginEnvImportOutcome): void;
}

export function fakeLoginEnvImport(): FakeLoginEnvImport {
  const asked: LoginEnvImportRequest[] = [];
  let outcome: LoginEnvImportOutcome = { outcome: 'unchanged', kept: [], skipped: [] };
  return {
    asked,
    setOutcome: next => {
      outcome = next;
    },
    import: async request => {
      asked.push(request);
      return outcome;
    },
  };
}

/**
 * The same login as the daemon PERSISTS it: the staged change above, derived by Logins' own change service into the file it writes
 * (one `claude` half and one `codex` half, as the preset declares them). The Logins unit test `derive-deepseek.test.ts` derives the
 * staged change and fails unless it equals this, so an end-to-end test that holds this file holds what production holds.
 */
export const DEEPSEEK_LOGIN_AS_PERSISTED = {
  harness: 'claude-code',
  store: 'environment',
  preset: 'deepseek',
  claude: {
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
    },
  },
  codex: {
    env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' },
    codexProvider: {
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/',
      keyVariable: 'DEEPSEEK_API_KEY',
      model: 'deepseek-flash',
    },
  },
  opencode: { env: { DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}' } },
} as const;

/**
 * The login file `fy login add deepseek` stages on a clean home (the CLI's own test pins that it stages exactly this): one shared
 * `env` under Claude Code's file kind, every value a `${secret:…}` reference or a plain address, never a key. Other packages'
 * end-to-end tests write it as the login the daemon holds, so what they start a ferret on is what the CLI makes.
 */
export const DEEPSEEK_LOGIN_AS_STAGED = {
  harness: 'claude-code',
  store: 'environment',
  preset: 'deepseek',
  env: {
    ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
    ANTHROPIC_AUTH_TOKEN: '${secret:DEEPSEEK_API_KEY}',
    DEEPSEEK_API_KEY: '${secret:DEEPSEEK_API_KEY}',
  },
} as const;

/** One shipped catalog as a picker reads it (see {@link SHIPPED_MODEL_CATALOGS}). */
export interface ShippedModelCatalog {
  readonly id: string;
  readonly label: string;
  readonly claude?: readonly ShippedModelEntry[];
  readonly codex?: readonly ShippedModelEntry[];
}

/** One model of a shipped catalog: the value a CLI is handed, its tier, efforts and window. */
export interface ShippedModelEntry {
  readonly id: string;
  readonly label: string;
  readonly tier: 'best' | 'balanced' | 'fast';
  readonly efforts: readonly string[];
  readonly context?: number;
}

/**
 * Every model catalog this build SHIPS (`daemon/data/models/*.yaml`) in the shape a consumer's picker reads: id, label and
 * each CLI's models (the value a CLI is handed, tier, efforts, window). Other packages' tests run their rules over the real
 * lists with it rather than a fixture. Held to the YAML by `scripts/built-ins.ts --check` and
 * `tests/unit/models/built-ins.test.ts`.
 */
export const SHIPPED_MODEL_CATALOGS: readonly ShippedModelCatalog[] =
  shippedModelCatalogs as readonly ShippedModelCatalog[];
