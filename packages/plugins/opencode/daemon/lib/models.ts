import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import type { LoginsApi, ModelCatalogSourcesView } from '@ferretry/plugin-logins/contract';

/** Catalog ids and models.dev's native provider ids are separate public identifiers. */
const PROVIDER_OF_CATALOG: Readonly<Record<string, string>> = {
  'azure-openai': 'azure',
  'google-gemini': 'google',
  kimi: 'moonshotai',
  qwen: 'alibaba',
  'vercel-ai-gateway': 'vercel',
};

/** Endpoint variants are login facts; their shared curated catalog cannot distinguish the plan. */
const PROVIDER_OF_PRESET: Readonly<Record<string, string>> = {
  'qwen-coding-plan': 'alibaba-coding-plan',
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
  const choices = models.map(model => ({
    id: named(model.id),
    label: model.label,
    ...(model.context === undefined ? {} : { context: model.context }),
    ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
  }));
  const preferred = models.find(model => model.default === true);
  return { choices, ...(preferred === undefined ? {} : { default: named(preferred.id) }) };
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
  if (sources.discovery === undefined) {
    const named =
      presetProvider ?? (catalogId === undefined ? undefined : (PROVIDER_OF_CATALOG[catalogId] ?? catalogId));
    return named === undefined || catalogId === undefined
      ? { choices: [] }
      : hostedChoices(sources.catalogs[catalogId], named, template.preset);
  }
  const providers = sources.discovery.providers;
  const matches = Object.entries(providers).filter(([, provider]) =>
    provider.env?.some(name => Object.hasOwn(template.env ?? {}, name)),
  );
  const providerId =
    presetProvider ??
    (catalogId === undefined
      ? matches.length === 1
        ? matches[0]?.[0]
        : undefined
      : (PROVIDER_OF_CATALOG[catalogId] ?? catalogId));
  const provider = providerId === undefined ? undefined : providers[providerId];
  if (provider === undefined || providerId === undefined) return { choices: [] };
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
