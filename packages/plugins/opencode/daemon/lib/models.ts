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

/** The catalog halves an OpenCode login may list from, most specific first: OpenCode's own, then the ones every install holds. */
const HALVES = ['opencode', 'claude', 'codex'] as const;

/**
 * What the HOSTED catalog lists for the login's provider, when no models.dev discovery is held (the default install
 * has none until the signed document arrives, and it carries only the providers Ferretry has a preset for).
 */
function hostedChoices(
  catalog: ModelCatalogSourcesView['catalogs'][string] | undefined,
  providerId: string,
): HarnessRuntimeModels {
  const half = HALVES.map(key => catalog?.[key]).find(candidate => candidate !== undefined);
  if (half === undefined) return { choices: [] };
  const named = (id: string): string => (id.startsWith(`${providerId}/`) ? id : `${providerId}/${id}`);
  const choices = half.models.map(model => ({
    id: named(model.id),
    label: model.label,
    ...(model.context === undefined ? {} : { context: model.context }),
    ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
  }));
  const preferred = half.models.find(model => model.default === true);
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
      : hostedChoices(sources.catalogs[catalogId], named);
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
