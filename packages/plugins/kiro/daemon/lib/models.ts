import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';

/** The levels `kiro-cli chat --effort` documents (`--help`: "low, medium, high, xhigh, max"). */
export const KIRO_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/**
 * Only `auto`, Kiro's own default, is listed: `kiro-cli chat --list-models` needs a signed-in account (measured: "Not logged
 * in"), and the vendor documents no other model id to pin. Without one entry Runtimes reads the list as "no models" and refuses
 * to start the runtime at all. A person may still name another model by its plain id. A live list is a follow-up (README: Known gaps).
 */
export function kiroModels(): HarnessRuntimeModels {
  return { choices: [{ id: 'auto', label: 'Auto' }], default: 'auto' };
}

/** A model as `--model` takes it: one plain token that can never read as a flag. */
export const KIRO_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,80}$/u;
