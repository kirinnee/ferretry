import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';

/** The levels `copilot --effort` takes; a model that reasons offers them all, the others none. */
export const COPILOT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Metadata only: the catalog's `copilot` half for the login's preset, else the one model the login's own `copilot:` half names
 * (`COPILOT_MODEL`, a plain value: a provider no preset knows); no status, credential store, provider call or Vault read. The
 * model the login names is the default when the list holds it.
 */
export async function copilotModels(
  logins: Pick<LoginsApi, 'environmentTemplates' | 'modelSources'> | undefined,
  login: string,
): Promise<HarnessRuntimeModels> {
  if (logins === undefined) return { choices: [] };
  const [templates, sources] = await Promise.all([logins.environmentTemplates(), logins.modelSources()]);
  const template = templates.find(item => item.id === login);
  if (template?.kind !== 'templates') return { choices: [] };
  const named = template.copilot?.env.COPILOT_MODEL;
  const own = named === undefined || named.includes('${') ? undefined : named;
  const catalogId = sources.presets.find(preset => preset.id === template.preset)?.catalog;
  const half = catalogId === undefined ? undefined : sources.catalogs[catalogId]?.copilot;
  if (half === undefined)
    return own === undefined ? { choices: [] } : { choices: [{ id: own, label: own }], default: own };
  const choices = half.models.map(model => ({
    id: model.id,
    label: model.label,
    ...(model.context === undefined ? {} : { context: model.context }),
    ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
    ...(model.reasoning === true ? { variants: COPILOT_EFFORTS } : {}),
  }));
  const preferred =
    own !== undefined && choices.some(choice => choice.id === own)
      ? own
      : half.models.find(model => model.default === true)?.id;
  // A list that marks no default (GitHub's docs name none): nothing is pinned, and a start with no model starts on the tool's own.
  return {
    choices,
    ...(preferred === undefined ? (choices.length > 0 ? { ownDefault: true as const } : {}) : { default: preferred }),
  };
}
