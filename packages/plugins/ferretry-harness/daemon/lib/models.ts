import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import type { ProviderPlan, Wire } from '../../contract/index.ts';

/** The efforts the agent forwards to a provider as `reasoning_effort`: a launch names one of these or none. */
export const FERRETRY_EFFORTS = ['low', 'medium', 'high'] as const;

/** One plain word a model or effort may be: it is written into a protocol call, never a path or a flag. */
export const CHOICE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$/u;

/**
 * The models a runtime of this harness may name: the ids the login's own provider listed (Logins keeps ids only), each shown
 * by its id. An id that is not a plain word is left out, never offered. The default is valid only when it exactly names a kept
 * choice (the login's preset default), so no first choice is ever implied. Every choice offers the agent's efforts: the agent
 * forwards `reasoning_effort` where the wire takes one and ignores it where it does not.
 */
export function modelsFromLogin(ids: readonly string[] | undefined, defaultModel?: string): HarnessRuntimeModels {
  const seen = new Set<string>();
  const choices = (ids ?? [])
    .filter(id => CHOICE.test(id) && !seen.has(id) && seen.add(id))
    .map(id => ({ id, label: id, reasoning: true, variants: FERRETRY_EFFORTS }));
  return defaultModel !== undefined && seen.has(defaultModel) ? { choices, default: defaultModel } : { choices };
}

/** The catalog half that names the models the login's wire serves: the Claude half is the Anthropic-compatible endpoint's, the Codex half the OpenAI ones'. The OpenCode half spells ids as `<provider>/<model>`, which no wire here accepts. */
const HALF_OF_WIRE: Readonly<Record<Wire, string>> = {
  'anthropic-messages': 'claude',
  'openai-chat': 'codex',
  'openai-responses': 'codex',
};

/**
 * The presets whose catalog is tied to the endpoint they resolve to (z.ai's catalog lists what z.ai's own endpoint serves).
 * A generic gateway preset (custom gateway, LiteLLM, OpenRouter, Vercel) has a catalog of stock ids that its endpoint may not
 * serve at all, so it never lends them to a login: only the login's live list and the plan default are offered.
 */
const CATALOG_TIED_PRESETS: ReadonlySet<string> = new Set(['zai-glm']);

/** The ids a catalog half lists (id, label and the like are not lists of models). */
const modelsOfHalf = (value: unknown): readonly string[] => {
  const models = (value as { readonly models?: unknown } | null)?.models;
  return Array.isArray(models) ? models.map((model: { readonly id: string }) => model.id) : [];
};

/**
 * The model ids of a login that has no live list recorded: what the catalog behind its preset lists in the half matching the
 * wire the login resolves to (the ids that endpoint takes, never another harness's spelling). A list is read only when somebody's
 * act causes it, and a preset whose Test is not a model list (z.ai's is a quota read) never records one, so the catalog is what a
 * login of it can offer. Never throws.
 */
async function catalogModelIds(
  logins: Pick<LoginsApi, 'environmentTemplates' | 'modelSources'>,
  login: string,
  wire: Wire,
): Promise<readonly string[]> {
  try {
    const [templates, sources] = await Promise.all([logins.environmentTemplates(), logins.modelSources()]);
    const template = templates.find(item => item.id === login);
    if (template?.kind !== 'templates') return [];
    if (template.preset === undefined || !CATALOG_TIED_PRESETS.has(template.preset)) return [];
    const catalogId = sources.presets.find(preset => preset.id === template.preset)?.catalog;
    const catalog = catalogId === undefined ? undefined : sources.catalogs[catalogId];
    return modelsOfHalf((catalog as Readonly<Record<string, unknown>> | undefined)?.[HALF_OF_WIRE[wire]]);
  } catch {
    return [];
  }
}

/**
 * The ids to offer for a login: the live list its provider gave when one is held, else the catalog models of its preset for the
 * wire its plan resolved to (no plan, no wire, no catalog models), and the plan's own default model among them either way (a
 * preset names it, so offering it implies nothing).
 */
export async function loginModelIds(
  logins: Pick<LoginsApi, 'modelLists' | 'environmentTemplates' | 'modelSources'> | undefined,
  login: string,
  plan: Pick<ProviderPlan, 'wire' | 'defaultModel'> | undefined,
): Promise<{ readonly ids: readonly string[]; readonly defaultModel?: string }> {
  const defaultModel = plan?.defaultModel;
  const live = logins === undefined ? undefined : (await logins.modelLists().catch(() => undefined))?.[login]?.ids;
  const listed =
    live !== undefined && live.length > 0
      ? live
      : logins === undefined || plan === undefined
        ? []
        : await catalogModelIds(logins, login, plan.wire);
  const ids = defaultModel === undefined || listed.includes(defaultModel) ? listed : [defaultModel, ...listed];
  return { ids: [...new Set(ids)], ...(defaultModel === undefined ? {} : { defaultModel }) };
}
