/**
 * THE RULES OF AN `opencode:` HALF — what a login file, a preset and an OpenCode launch all agree on (docs/provider-presets.md
 * § OpenCode on your own provider). It is the SAME rule the `copilot:` half keeps (`copilot-provider.ts`): a name allowlist, the key
 * as exactly one whole `${secret:NAME}` reference (`keyReferenceIssue`), nothing but a key in the half. One owner, so a login a person
 * writes by hand and one a preset builds are judged by the same sentences, and the launch reserves exactly the variables this file
 * names (`Harness.loginOwnedEnv`).
 *
 * OpenCode reads a provider's key from the variable models.dev lists for that provider (`ZHIPU_API_KEY`) and enables the provider by
 * itself, so the half sets KEY variables only: a name shaped `…_API_KEY`, `…_AUTH_TOKEN` or `…_BEARER_TOKEN[_…]`. The catalog's own
 * list is hundreds of names and changes, so the allowlist is this shape, not a list. OpenCode's own selectors (`OPENCODE_…`) are
 * never in it: Ferretry sets or clears those for every launch. Pure: no IO.
 */
import { keyReferenceIssue } from './copilot-provider.ts';

/** The half's key in a login file and in a sentence. */
export const OPENCODE_HALF_KEY = 'opencode';

/** Whether `name` is one of OpenCode's own selectors (its config, server, database or home); Ferretry sets or clears every one. */
export const isOpencodeSelector = (name: string): boolean => name.startsWith('OPENCODE_');

const KEY_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_KEY|AUTH_TOKEN|BEARER_TOKEN(?:_[A-Z0-9]+)?)$/u;

/**
 * Whether `name` is a provider key variable: the ONLY kind an `opencode:` half may set, and what an OpenCode launch reserves for its
 * login, so the two never disagree about whose a variable is.
 */
export const isOpencodeProviderVariable = (name: string): boolean => !isOpencodeSelector(name) && KEY_NAME.test(name);

/**
 * The sentence one variable of an `opencode:` half breaks: its NAME against the allowlist, then its VALUE (`undefined` when it has
 * none yet, as a preset's variable the person fills in), or `undefined` when it is fine.
 */
export function opencodeVariableIssue(name: string, value: string | undefined): string | undefined {
  if (isOpencodeSelector(name))
    return `the "opencode:" half sets provider variables only; ${name} selects OpenCode’s own configuration and is set by Ferretry`;
  if (!isOpencodeProviderVariable(name))
    return `${name} is not a variable the "opencode:" half takes; it sets provider key variables only (…_API_KEY, …_AUTH_TOKEN or …_BEARER_TOKEN)`;
  return value === undefined ? undefined : keyReferenceIssue(name, value, OPENCODE_HALF_KEY);
}

/** Every sentence an `opencode:` half's variables break: the allowlist, and every key as an exact reference. */
export function opencodeEnvIssues(env: Readonly<Record<string, string>>): readonly string[] {
  return Object.entries(env).flatMap(([name, value]) => opencodeVariableIssue(name, value) ?? []);
}
