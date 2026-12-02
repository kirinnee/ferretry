import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';

/** The levels `kiro-cli chat --effort` documents (`--help`: "low, medium, high, xhigh, max"). */
export const KIRO_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * No model is listed: `kiro-cli chat --list-models` needs a signed-in account (measured: "Not logged in"), and the vendor
 * documents no model ids to pin. A runtime therefore starts on Kiro's own default, and a person may still name a model by its
 * plain id. A live list is the follow-up that comes with the API-key sign-in (README: Known gaps).
 */
export function kiroModels(): HarnessRuntimeModels {
  return { choices: [] };
}

/** A model as `--model` takes it: one plain token that can never read as a flag. */
export const KIRO_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,80}$/u;
