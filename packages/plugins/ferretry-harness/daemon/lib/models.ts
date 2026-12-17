import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';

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

/** A catalog's per-harness half, told from the catalog's own fields (id, label and the like are not lists of models). */
const modelsOfHalf = (value: unknown): readonly string[] => {
  const models = (value as { readonly models?: unknown } | null)?.models;
  return Array.isArray(models) ? models.map((model: { readonly id: string }) => model.id) : [];
};

/**
 * The model ids of a login that has no live list recorded: what the catalog behind its preset lists, every harness's half
 * pooled, once each (they name one provider's models). A list is read only when somebody's act causes it, and a preset whose Test is not a model list
 * (z.ai's is a quota read) never records one, so the catalog is what a login of it can offer. Never throws.
 */
async function catalogModelIds(
  logins: Pick<LoginsApi, 'environmentTemplates' | 'modelSources'>,
  login: string,
): Promise<readonly string[]> {
  try {
    const [templates, sources] = await Promise.all([logins.environmentTemplates(), logins.modelSources()]);
    const template = templates.find(item => item.id === login);
    if (template?.kind !== 'templates') return [];
    const catalogId = sources.presets.find(preset => preset.id === template.preset)?.catalog;
    const catalog = catalogId === undefined ? undefined : sources.catalogs[catalogId];
    return Object.values(catalog ?? {}).flatMap(modelsOfHalf);
  } catch {
    return [];
  }
}

/**
 * The ids to offer for a login: the live list its provider gave when one is held, else the catalog models of its preset,
 * and the plan's own default model among them either way (a preset names it, so offering it implies nothing).
 */
export async function loginModelIds(
  logins: Pick<LoginsApi, 'modelLists' | 'environmentTemplates' | 'modelSources'> | undefined,
  login: string,
  defaultModel?: string,
): Promise<{ readonly ids: readonly string[]; readonly defaultModel?: string }> {
  const live = logins === undefined ? undefined : (await logins.modelLists().catch(() => undefined))?.[login]?.ids;
  const listed =
    live !== undefined && live.length > 0 ? live : logins === undefined ? [] : await catalogModelIds(logins, login);
  const ids = defaultModel === undefined || listed.includes(defaultModel) ? listed : [defaultModel, ...listed];
  return { ids: [...new Set(ids)], ...(defaultModel === undefined ? {} : { defaultModel }) };
}
