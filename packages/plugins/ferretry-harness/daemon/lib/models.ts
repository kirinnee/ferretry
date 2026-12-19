import type { HarnessRuntimeModels } from '@ferretry/core-ferrets/contract';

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
