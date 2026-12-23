import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import type { EnvironmentLoginTemplate, LoginsApi } from '@ferretry/plugin-logins/contract';
import type { ProviderPlan, Wire } from '../../contract/index.ts';

/** The efforts the agent forwards to a provider as `reasoning_effort`: a launch names one of these or none. */
export const FERRETRY_EFFORTS = ['low', 'medium', 'high'] as const;

/**
 * One plain word a model or effort may be: it is written into a protocol call, never a path or a flag. OpenRouter's names for
 * "the newest of a family" start with `~` (`~anthropic/claude-sonnet-latest`).
 */
export const CHOICE = /^~?[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$/u;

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
 * The presets whose catalog is tied to the endpoint they resolve to, with the one host that endpoint has (z.ai's catalog lists what
 * z.ai's own endpoint serves). A generic gateway preset (custom gateway, LiteLLM, Vercel) has a catalog of stock ids that
 * its endpoint may not serve at all, so it never lends them to a login; and a tied preset lends them only while the login's address
 * is the preset's own host (a login may point the same preset at another endpoint), so otherwise only the login's live list and the
 * plan default are offered.
 */
const CATALOG_TIED_PRESETS: Readonly<Record<string, string>> = {
  'zai-glm': 'api.z.ai',
  deepseek: 'api.deepseek.com',
  minimax: 'api.minimax.io',
  kimi: 'api.moonshot.ai',
  openrouter: 'openrouter.ai',
};

/** The ids a catalog half lists, and the one it marks default (id, label and the like are not lists of models). */
const modelsOfHalf = (value: unknown): { readonly ids: readonly string[]; readonly default?: string } => {
  const models = (value as { readonly models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return { ids: [] };
  const rows = models as readonly { readonly id: string; readonly default?: boolean }[];
  const preferred = rows.find(model => model.default === true)?.id;
  return { ids: rows.map(model => model.id), ...(preferred === undefined ? {} : { default: preferred }) };
};

/**
 * The address a login really reaches: the plan's fixed one, else the value of the variable the plan names, read from the login's own
 * (shared, Claude and Codex) environments. A value that is a secret reference, not a URL, or not https is no address at all.
 */
function resolvedHost(
  template: Extract<EnvironmentLoginTemplate, { kind: 'templates' }>,
  plan: Pick<ProviderPlan, 'baseUrl' | 'baseUrlVar'>,
): string | undefined {
  const env = { ...template.env, ...template.claude?.env, ...template.codex?.env };
  const raw = plan.baseUrl ?? (plan.baseUrlVar === undefined ? undefined : env[plan.baseUrlVar]);
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' ? url.hostname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The models Ferretry's own list knows for a login (its default, and its ids while no live list is recorded): what the catalog
 * behind its preset lists in the half matching the wire the login resolves to (the ids that endpoint takes, never another harness's spelling), and only when the login's resolved
 * address is the host the preset's catalog describes. A list is read only when somebody's act causes it, and a preset whose Test is
 * not a model list (z.ai's is a quota read) never records one, so the catalog is what a login of it can offer. Never throws.
 */
async function catalogModels(
  logins: Pick<LoginsApi, 'environmentTemplates' | 'modelSources'>,
  login: string,
  plan: Pick<ProviderPlan, 'wire' | 'baseUrl' | 'baseUrlVar'>,
): Promise<{ readonly ids: readonly string[]; readonly default?: string }> {
  try {
    const [templates, sources] = await Promise.all([logins.environmentTemplates(), logins.modelSources()]);
    const template = templates.find(item => item.id === login);
    if (template?.kind !== 'templates' || template.preset === undefined) return { ids: [] };
    const host = CATALOG_TIED_PRESETS[template.preset];
    if (host === undefined || resolvedHost(template, plan) !== host) return { ids: [] };
    const catalogId = sources.presets.find(preset => preset.id === template.preset)?.catalog;
    const catalog = catalogId === undefined ? undefined : sources.catalogs[catalogId];
    return modelsOfHalf((catalog as Readonly<Record<string, unknown>> | undefined)?.[HALF_OF_WIRE[plan.wire]]);
  } catch {
    return { ids: [] };
  }
}

/**
 * The ids to offer for a login: the live list its provider gave when one is held, else the catalog models of its preset for the
 * wire its plan resolved to and the address it really reaches (no plan, no wire, no matching host, no catalog models), and the
 * plan's own default model among them either way (a preset names it, so offering it implies nothing). When the plan names none the
 * catalog's own default stays, but only while the ids offered hold it: a live list without it names none.
 */
export async function loginModelIds(
  logins: Pick<LoginsApi, 'modelLists' | 'environmentTemplates' | 'modelSources'> | undefined,
  login: string,
  plan: Pick<ProviderPlan, 'wire' | 'baseUrl' | 'baseUrlVar' | 'defaultModel'> | undefined,
): Promise<{ readonly ids: readonly string[]; readonly defaultModel?: string }> {
  const live = logins === undefined ? undefined : (await logins.modelLists().catch(() => undefined))?.[login]?.ids;
  const fromLive = live !== undefined && live.length > 0;
  const catalog =
    logins === undefined || plan === undefined || (fromLive && plan.defaultModel !== undefined)
      ? { ids: [] as readonly string[] }
      : await catalogModels(logins, login, plan);
  const listed = fromLive ? live : catalog.ids;
  const known = catalog.default !== undefined && listed.includes(catalog.default) ? catalog.default : undefined;
  const defaultModel = plan?.defaultModel ?? known;
  const ids = defaultModel === undefined || listed.includes(defaultModel) ? listed : [defaultModel, ...listed];
  return { ids: [...new Set(ids)], ...(defaultModel === undefined ? {} : { defaultModel }) };
}
