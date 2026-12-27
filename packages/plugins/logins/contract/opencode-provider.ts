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
interface NativeKeyRow {
  readonly variable: string;
  readonly from: readonly string[];
  /** How a sentence names the maker. */
  readonly maker: string;
  /**
   * The host(s) the maker's OWN address has, the one OpenCode talks to (its half carries no address, so it always uses the maker's
   * default). A login that stands at another host must not hand OpenCode its key: that key may belong to a gateway.
   */
  readonly hosts: readonly string[];
}
const PRESET_NATIVE_KEY: Readonly<Record<string, NativeKeyRow>> = {
  'zai-glm': { variable: 'ZHIPU_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN', 'ZAI_API_KEY'], maker: 'Z.ai', hosts: ['api.z.ai'] },
  'qwen-coding-plan': {
    variable: 'ALIBABA_CODING_PLAN_API_KEY',
    from: ['ALIBABA_CODING_PLAN_API_KEY', 'DASHSCOPE_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    maker: 'Alibaba Cloud',
    hosts: ['coding-intl.dashscope.aliyuncs.com'],
  },
  deepseek: { variable: 'DEEPSEEK_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN'], maker: 'DeepSeek', hosts: ['api.deepseek.com'] },
  minimax: { variable: 'MINIMAX_API_KEY', from: ['ANTHROPIC_API_KEY'], maker: 'MiniMax', hosts: ['api.minimax.io'] },
  kimi: { variable: 'MOONSHOT_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN', 'KIMI_API_KEY'], maker: 'Moonshot', hosts: ['api.moonshot.ai'] },
  openrouter: { variable: 'OPENROUTER_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN'], maker: 'OpenRouter', hosts: ['openrouter.ai'] },
  mistral: { variable: 'MISTRAL_API_KEY', from: [], maker: 'Mistral', hosts: ['api.mistral.ai'] },
};

/**
 * The whole origin of an address (scheme, host and port, a default port left out), or `undefined` when it is not one (a reference, an
 * empty value, text). The WHOLE host, never a part of the text: `api.deepseek.com.example` is another host.
 */
const originOf = (address: string): string | undefined => {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Whether an address a login holds is at `own` (the preset's own address). An empty or absent value is the preset's own; a value that is
 * not an address (a `${secret:…}` reference, text) is NOT, because nobody can say where it points.
 */
export function atOwnAddress(given: string | undefined, own: string | undefined): boolean {
  if (given === undefined || given.length === 0) return true;
  const origin = originOf(given);
  const ownOrigin = own === undefined ? undefined : originOf(own);
  return origin !== undefined && ownOrigin !== undefined && origin === ownOrigin;
}

/** The fields of a login this module reads (a login file, or the template Runtimes and OpenCode read). */
export interface OpencodeLoginShape {
  readonly preset?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly claude?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
  readonly codex?:
    | {
        readonly env?: Readonly<Record<string, string>> | undefined;
        readonly codexProvider?: { readonly baseUrl?: string | undefined } | undefined;
      }
    | undefined;
  readonly opencode?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
}

/**
 * Whether a login made from a preset in the table stands at its preset's OWN address: the plain `ANTHROPIC_BASE_URL` it holds, and the
 * base address of its Codex provider, are each absent or at one of the maker's own hosts. A login of a preset outside the table makes
 * no such claim (`true`). Pure.
 */
export function standsAtPresetAddress(login: OpencodeLoginShape): boolean {
  const row = login.preset === undefined ? undefined : PRESET_NATIVE_KEY[login.preset];
  if (row === undefined) return true;
  const own = (address: string | undefined): boolean =>
    address === undefined || address.length === 0 || row.hosts.some(host => atOwnAddress(address, `https://${host}`));
  return (
    own(login.claude?.env?.ANTHROPIC_BASE_URL ?? login.env?.ANTHROPIC_BASE_URL) &&
    own(login.codex?.codexProvider?.baseUrl)
  );
}

/** Whether a login's preset is mapped and the login stands at another address, with no half of its own to say otherwise. */
export const opencodeAddressChanged = (login: OpencodeLoginShape): boolean =>
  login.opencode === undefined &&
  login.preset !== undefined &&
  PRESET_NATIVE_KEY[login.preset] !== undefined &&
  !standsAtPresetAddress(login);

/** The one sentence a launch says for such a login. */
export const opencodeAddressSentence = (login: OpencodeLoginShape): string =>
  `OpenCode uses ${PRESET_NATIVE_KEY[login.preset ?? '']?.maker ?? 'the maker'}'s own address, this login uses another one.`;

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
  if (mapped === undefined || !standsAtPresetAddress(login)) return undefined;
  // The explicit native reference comes FIRST (a login that already holds `ZHIPU_API_KEY` spends that one), then each sibling in order.
  for (const name of new Set([mapped.variable, ...mapped.from])) {
    const value = login.claude?.env?.[name] ?? login.env?.[name] ?? login.codex?.env?.[name];
    if (value !== undefined && keyReferenceIssue(mapped.variable, value, OPENCODE_HALF_KEY) === undefined)
      return { [mapped.variable]: value };
  }
  return undefined;
}
