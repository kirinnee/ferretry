import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import { type LoginsApi, opencodeNativeEnv } from '@ferretry/plugin-logins/contract';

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
  // Z.ai's GLM Coding Plan key is models.dev's `zai-coding-plan` provider (not `zai`, the pay-as-you-go one the shared catalog id names).
  'zai-glm': 'zai-coding-plan',
};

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
  if (template?.kind !== 'templates' || sources.discovery === undefined) return { choices: [] };
  const catalogId = sources.presets.find(preset => preset.id === template.preset)?.catalog;
  const providers = sources.discovery.providers;
  // The key OpenCode is given: its own half, or the one its preset maps from a key the login already holds. A login that gives
  // it none lists no model it could not run.
  const native = opencodeNativeEnv(template);
  const given = native ?? template.env ?? {};
  const matches = Object.entries(providers).filter(([, provider]) =>
    provider.env?.some(name => Object.hasOwn(given, name)),
  );
  const providerId =
    (template.preset === undefined ? undefined : PROVIDER_OF_PRESET[template.preset]) ??
    (catalogId === undefined
      ? matches.length === 1
        ? matches[0]?.[0]
        : undefined
      : (PROVIDER_OF_CATALOG[catalogId] ?? catalogId));
  const provider = providerId === undefined ? undefined : providers[providerId];
  if (provider === undefined || providerId === undefined) return { choices: [] };
  // A preset's provider is named by the preset, not by a variable: it still needs the key its provider reads.
  if (
    template.preset !== undefined &&
    PROVIDER_OF_PRESET[template.preset] !== undefined &&
    !provider.env?.some(name => Object.hasOwn(given, name))
  )
    return { choices: [] };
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
