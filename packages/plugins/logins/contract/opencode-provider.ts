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

/**
 * A login made BEFORE the `opencode:` half existed spends one key for OpenCode too, when its preset says its Claude (or Codex)
 * variable and OpenCode's provider variable are the same provider key: the preset's own claim, never a guess from a name. It is a
 * table, not a rule: a preset joins it only when its file declares the same `secretName` for both variables.
 */
const PRESET_NATIVE_KEY: Readonly<Record<string, { readonly variable: string; readonly from: readonly string[] }>> = {
  'zai-glm': { variable: 'ZHIPU_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN', 'ZAI_API_KEY'] },
  'qwen-coding-plan': {
    variable: 'ALIBABA_CODING_PLAN_API_KEY',
    from: ['ALIBABA_CODING_PLAN_API_KEY', 'DASHSCOPE_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  },
  deepseek: { variable: 'DEEPSEEK_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN'] },
  minimax: { variable: 'MINIMAX_API_KEY', from: ['ANTHROPIC_API_KEY'] },
  kimi: { variable: 'MOONSHOT_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN', 'KIMI_API_KEY'] },
  openrouter: { variable: 'OPENROUTER_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN'] },
  mistral: { variable: 'MISTRAL_API_KEY', from: [] },
};

/** The fields of a login this module reads (a login file, or the template Runtimes and OpenCode read). */
export interface OpencodeLoginShape {
  readonly preset?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly claude?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
  readonly codex?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
  readonly opencode?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
}

/**
 * Whether a login made for a preset that spends ONE provider key on several tools gives OpenCode none: no `opencode:` half and no
 * whole `${secret:NAME}` reference its preset maps. A launch is refused for it (and its model list is empty) rather than started
 * with nothing to sign in with, and the sentence says what to do.
 */
export function opencodeKeyMissing(login: OpencodeLoginShape): boolean {
  return (
    login.opencode === undefined &&
    login.preset !== undefined &&
    PRESET_NATIVE_KEY[login.preset] !== undefined &&
    opencodeNativeEnv(login) === undefined
  );
}

/**
 * The provider variables OpenCode is given by a login: its own `opencode:` half, else — for a login made before that half — the one
 * key variable its preset maps (the provider's own native variable if the login already holds it as a whole reference, else a sibling's) from a whole `${secret:NAME}` reference the login already holds (never a raw value, never a partial
 * reference). `undefined` when the login gives OpenCode no native provider key, so a model list and a launch agree on the same fact.
 */
export function opencodeNativeEnv(login: OpencodeLoginShape): Readonly<Record<string, string>> | undefined {
  if (login.opencode !== undefined) return login.opencode.env ?? {};
  const mapped = login.preset === undefined ? undefined : PRESET_NATIVE_KEY[login.preset];
  if (mapped === undefined) return undefined;
  // The explicit native reference comes FIRST (a login that already holds `ZHIPU_API_KEY` spends that one), then each sibling in order.
  for (const name of new Set([mapped.variable, ...mapped.from])) {
    const value = login.claude?.env?.[name] ?? login.env?.[name] ?? login.codex?.env?.[name];
    if (value !== undefined && keyReferenceIssue(mapped.variable, value, OPENCODE_HALF_KEY) === undefined)
      return { [mapped.variable]: value };
  }
  return undefined;
}
