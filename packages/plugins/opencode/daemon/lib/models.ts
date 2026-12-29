import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import {
  type LoginsApi,
  type ModelCatalogSourcesView,
  opencodeAddressChanged,
  opencodeNativeEnv,
} from '@ferretry/plugin-logins/contract';

/** Catalog ids and models.dev's native provider ids are separate public identifiers. */
const PROVIDER_OF_CATALOG: Readonly<Record<string, string>> = {
  'azure-openai': 'azure',
  'google-gemini': 'google',
  kimi: 'moonshotai',
  // Mistral's preset is made for Codex, so its catalog is the Codex one; OpenCode's provider is plain `mistral`.
  'mistral-codex': 'mistral',
  qwen: 'alibaba',
  'vercel-ai-gateway': 'vercel',
};

/** Endpoint variants are login facts; their shared curated catalog cannot distinguish the plan. */
const PROVIDER_OF_PRESET: Readonly<Record<string, string>> = {
  'qwen-coding-plan': 'alibaba-coding-plan',
  // MiniMax's Token Plan key is OpenCode's `minimax-coding-plan` provider (the same MINIMAX_API_KEY also opens the pay-by-use `minimax` one,
  // which would bill by use): only the plan's own shop is listed and started on.
  minimax: 'minimax-coding-plan',
  // The GLM Coding Plan key is OpenCode's `zai-coding-plan` provider, not the pay-as-you-go `zai` one.
  'zai-glm': 'zai-coding-plan',
};

type ModelHalf = {
  readonly models: readonly {
    readonly id: string;
    readonly label: string;
    readonly context?: number;
    readonly reasoning?: boolean;
    readonly default?: boolean;
  }[];
};

/**
 * The key variables OpenCode reads for each provider the HOSTED catalog can name (models.dev's `env` of that provider), for the
 * path with no discovery to read them from. A login lists a hosted provider's models only when it holds one of THESE: a variable
 * that merely exists (another provider's key) authenticates nothing for this provider. A provider not named here lists nothing.
 */
const HOSTED_PROVIDER_KEYS: Readonly<Record<string, readonly string[]>> = {
  'zai-coding-plan': ['ZHIPU_API_KEY'],
  'minimax-coding-plan': ['MINIMAX_API_KEY'],
  'alibaba-coding-plan': ['ALIBABA_CODING_PLAN_API_KEY'],
  alibaba: ['DASHSCOPE_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  google: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  xai: ['XAI_API_KEY'],
  moonshotai: ['MOONSHOT_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
};

/**
 * What a CREDENTIAL is for a provider whose own rule the checked-in catalog (models.dev's `env`) cannot say by a variable's name: a
 * list of ALTERNATIVES, each the variables that TOGETHER authenticate. Amazon Bedrock takes a bearer token OR an access key id WITH
 * its secret access key; its `AWS_REGION` is metadata and a key id alone is half a pair, so neither authenticates by itself.
 */
const CREDENTIAL_SETS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  'amazon-bedrock': [['AWS_BEARER_TOKEN_BEDROCK'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']],
};

/**
 * Every other provider: a variable that ends in KEY, TOKEN, SECRET or CREDENTIALS is a credential. A provider's `env` list also names
 * account and resource METADATA (`AZURE_RESOURCE_NAME`, `CLOUDFLARE_ACCOUNT_ID`, `*_BASE_URL`) and key IDS (`*_KEY_ID`), which
 * authenticate nothing alone: holding only those never makes a login eligible for a provider's list.
 */
const CREDENTIAL_SUFFIX = /(?:KEY|TOKEN|SECRET|CREDENTIALS)$/u;

/**
 * Whether the variables a login hands OpenCode (its own half, or a legacy shared environment) hold a CREDENTIAL for `provider`: the
 * provider's own explicit set where there is one, else a variable of `names` the suffix rule calls a credential.
 */
const holdsCredential = (
  given: Readonly<Record<string, string>>,
  provider: string,
  names: readonly string[] | undefined,
): boolean => {
  const sets = CREDENTIAL_SETS[provider];
  return sets !== undefined
    ? sets.some(set => set.every(name => Object.hasOwn(given, name)))
    : names?.some(name => CREDENTIAL_SUFFIX.test(name) && Object.hasOwn(given, name)) === true;
};

/**
 * Presets whose Claude or Codex half names the SAME ids OpenCode's provider serves (checked against models.dev): only
 * these may borrow another harness's half. Any other preset's Claude/Codex ids are the harness's own spelling
 * (`claude-code/anthropic/claude-opus-5.5` on Vercel, where OpenCode's id is `anthropic/claude-opus-5.5`), so they are
 * never prefixed into an OpenCode choice.
 */
const BORROWABLE_HALVES: Readonly<Record<string, readonly string[]>> = {
  'zai-glm': ['claude'],
};

/**
 * The model ids OpenCode's `zai-coding-plan` provider lists, read from https://models.dev/providers/zai-coding-plan/ on
 * 2026-12-17. A borrowed Claude half is a mutable catalog that may also hold pay-as-you-go ids (`glm-5.3-flashx`) this
 * provider does not serve, so a borrowed id is offered only when it is named here.
 */
const ZAI_CODING_PLAN_IDS: ReadonlySet<string> = new Set(['glm-5.3', 'glm-5.3-flash', 'glm-5.4']);

/**
 * What the HOSTED catalog lists for the login's provider, when no models.dev discovery is held (the default install
 * has none until the signed document arrives, and it carries only the providers Ferretry has a preset for): the
 * OpenCode half, then a borrowed half only when the preset's mapping is verified.
 */
function hostedChoices(
  catalog: ModelCatalogSourcesView['catalogs'][string] | undefined,
  providerId: string,
  preset: string | undefined,
): HarnessRuntimeModels {
  const keys = ['opencode', ...(preset === undefined ? [] : (BORROWABLE_HALVES[preset] ?? []))];
  const halves = catalog as Readonly<Record<string, ModelHalf | undefined>> | undefined;
  const key = keys.find(candidate => halves?.[candidate] !== undefined);
  const half = key === undefined ? undefined : halves?.[key];
  if (half === undefined) return { choices: [] };
  const borrowed = key !== 'opencode';
  const models = borrowed ? half.models.filter(model => ZAI_CODING_PLAN_IDS.has(model.id)) : half.models;
  const named = (id: string): string => (id.startsWith(`${providerId}/`) ? id : `${providerId}/${id}`);
  // A bare id and the same id already qualified are ONE choice once named (a duplicate id is refused downstream): the first row wins.
  const seen = new Set<string>();
  const choices = models.flatMap(model => {
    const id = named(model.id);
    if (seen.has(id)) return [];
    seen.add(id);
    return [
      {
        id,
        label: model.label,
        ...(model.context === undefined ? {} : { context: model.context }),
        ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
      },
    ];
  });
  const preferred = models.find(model => model.default === true);
  return { choices, ...(preferred === undefined ? {} : { default: named(preferred.id) }) };
}

/**
 * Every provider key variable models.dev lists (the `env` of each provider): the names a launch strips unless its login gives them.
 * Metadata only: no status, credential store, provider call or Vault read; empty when the catalog is not read yet.
 */
export async function opencodeProviderEnvironment(
  logins: Pick<LoginsApi, 'modelSources'> | undefined,
): Promise<readonly string[]> {
  if (logins === undefined) return [];
  const providers = (await logins.modelSources()).discovery?.providers ?? {};
  return [...new Set(Object.values(providers).flatMap(provider => provider.env ?? []))];
}

/** Metadata only: templates retain secret references; no status, credential store, provider call or Vault read. */
export async function opencodeModels(
  logins: Pick<LoginsApi, 'environmentTemplates' | 'modelSources'> | undefined,
  login: string,
  nowMs: number,
): Promise<HarnessRuntimeModels> {
  if (logins === undefined) return { choices: [] };
  const [templates, sources] = await Promise.all([logins.environmentTemplates(), logins.modelSources()]);
  const template = templates.find(item => item.id === login);
  if (template?.kind !== 'templates') return { choices: [] };
  const catalogId = sources.presets.find(preset => preset.id === template.preset)?.catalog;
  const presetProvider = template.preset === undefined ? undefined : PROVIDER_OF_PRESET[template.preset];
  // The key OpenCode is given: its own half, or the one its preset maps from a key the login already holds. A login that gives
  // it none lists no model it could not run, with or without discovery (so no catalog fallback offers a model it cannot launch).
  const native = opencodeNativeEnv(template);
  if (opencodeAddressChanged(template) || (presetProvider !== undefined && native === undefined))
    return { choices: [] };
  const given = native ?? template.env ?? {};
  if (sources.discovery === undefined) {
    const named =
      presetProvider ?? (catalogId === undefined ? undefined : (PROVIDER_OF_CATALOG[catalogId] ?? catalogId));
    return named === undefined || catalogId === undefined || !holdsCredential(given, named, HOSTED_PROVIDER_KEYS[named])
      ? { choices: [] }
      : hostedChoices(sources.catalogs[catalogId], named, template.preset);
  }
  const providers = sources.discovery.providers;
  const matches = Object.entries(providers).filter(([id, provider]) => holdsCredential(given, id, provider.env));
  const providerId =
    presetProvider ??
    (catalogId === undefined
      ? matches.length === 1
        ? matches[0]?.[0]
        : undefined
      : (PROVIDER_OF_CATALOG[catalogId] ?? catalogId));
  const provider = providerId === undefined ? undefined : providers[providerId];
  if (provider === undefined || providerId === undefined) return { choices: [] };
  // Whatever named the provider (a preset, a catalog or a variable), the login must hold the key THIS provider reads: another provider's
  // key, or a variable that merely exists, authenticates nothing here.
  if (!holdsCredential(given, providerId, provider.env)) return { choices: [] };
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const choices = Object.entries(provider.models).flatMap(([id, model]) => {
    if (
      model.tool_call !== true ||
      model.status === 'retiring' ||
      (model.retires !== undefined && model.retires <= today)
    )
      return [];
    return [
      {
        id: `${providerId}/${id}`,
        label: model.name,
        ...(model.limit?.context === undefined || model.limit.context === 0 ? {} : { context: model.limit.context }),
        ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
      },
    ];
  });
  const curated =
    catalogId === undefined
      ? undefined
      : sources.catalogs[catalogId]?.opencode?.models.find(model => model.default === true)?.id;
  const preferred =
    curated === undefined
      ? undefined
      : choices.find(choice => choice.id === curated || choice.id === `${providerId}/${curated}`)?.id;
  return { choices, ...(preferred === undefined ? {} : { default: preferred }) };
}
