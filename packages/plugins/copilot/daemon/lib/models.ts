import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';

/** The levels `copilot --effort` takes; a model that reasons offers them all, the others none. */
export const COPILOT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Metadata only: the catalog's `copilot` half for the login's preset; no status, credential store, provider call or Vault read. */
export async function copilotModels(
  logins: Pick<LoginsApi, 'environmentTemplates' | 'modelSources'> | undefined,
  login: string,
): Promise<HarnessRuntimeModels> {
  if (logins === undefined) return { choices: [] };
  const [templates, sources] = await Promise.all([logins.environmentTemplates(), logins.modelSources()]);
  const template = templates.find(item => item.id === login);
  if (template?.kind !== 'templates') return { choices: [] };
  const catalogId = sources.presets.find(preset => preset.id === template.preset)?.catalog;
  const half = catalogId === undefined ? undefined : sources.catalogs[catalogId]?.copilot;
  if (half === undefined) return { choices: [] };
  const choices = half.models.map(model => ({
    id: model.id,
    label: model.label,
    ...(model.context === undefined ? {} : { context: model.context }),
    ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
    ...(model.reasoning === true ? { variants: COPILOT_EFFORTS } : {}),
  }));
  const preferred = half.models.find(model => model.default === true)?.id;
  return { choices, ...(preferred === undefined ? {} : { default: preferred }) };
}
