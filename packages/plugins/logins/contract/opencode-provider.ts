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
import { secretReferencesIn } from '@ferretry/core-vault/contract';
import { keyReferenceIssue } from './copilot-provider.ts';
import { holdsAddress, hostOfAddress, plainValuesOf } from './maker-address.ts';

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
}
const PRESET_NATIVE_KEY: Readonly<Record<string, NativeKeyRow>> = {
  'zai-glm': { variable: 'ZHIPU_API_KEY', from: ['ANTHROPIC_AUTH_TOKEN', 'ZAI_API_KEY'] },
  'qwen-coding-plan': {
    variable: 'ALIBABA_CODING_PLAN_API_KEY',
    from: ['ALIBABA_CODING_PLAN_API_KEY', 'DASHSCOPE_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  },
};

/**
 * THE MAKERS AND THEIR OWN HOSTS. OpenCode reads a maker's key variable and always talks to that maker's own address (the pinned 2.4.5
 * reads no base address from a variable), and Deepseek's dsh talks to DeepSeek alone. So both start only on a login that stands at one of
 * these hosts; a host that begins with a dot is every host under it (a resource's own name). A unit row walks every built-in preset: one that gives
 * OpenCode a key it reads must have its row here, and must stand at it as it is made.
 */
const MAKER_ADDRESS: Readonly<Record<string, { readonly maker: string; readonly hosts: readonly string[] }>> = {
  'zai-glm': { maker: 'Z.ai', hosts: ['api.z.ai'] },
  'qwen-coding-plan': { maker: 'Alibaba Cloud', hosts: ['coding-intl.dashscope.aliyuncs.com'] },
  'anthropic-api-key': { maker: 'Anthropic', hosts: ['api.anthropic.com'] },
  'amazon-bedrock-api-key': { maker: 'Amazon Bedrock', hosts: ['.amazonaws.com'] },
  'microsoft-foundry-api-key': { maker: 'Microsoft Foundry', hosts: ['.services.ai.azure.com'] },
  'azure-openai': { maker: 'Azure OpenAI', hosts: ['.openai.azure.com'] },
  'openai-api-key': { maker: 'OpenAI', hosts: ['api.openai.com'] },
  deepseek: { maker: 'DeepSeek', hosts: ['api.deepseek.com'] },
  kimi: { maker: 'Kimi', hosts: ['api.moonshot.ai', 'api.moonshot.cn'] },
  minimax: { maker: 'MiniMax', hosts: ['api.minimax.io', 'api.minimaxi.com'] },
  mistral: { maker: 'Mistral', hosts: ['api.mistral.ai'] },
  openrouter: { maker: 'OpenRouter', hosts: ['openrouter.ai'] },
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
  readonly copilot?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
  /** The Codex provider of a login made for Codex alone: kept at the top of the file, not inside a half. */
  readonly codexProvider?: { readonly baseUrl?: string | undefined } | undefined;
  readonly opencode?: { readonly env?: Readonly<Record<string, string>> | undefined } | undefined;
}

/**
 * Whether a login made from a maker in the table stands at its maker's OWN address: EVERY plain address the login holds — each address
 * variable of its env, Claude, Codex and Copilot halves, and the base address of its Codex provider (inside the Codex half and at the top
 * of a login made for Codex alone) — is absent, empty, or at one of the maker's own hosts over https. Each address is asked by itself: an
 * empty one never hides another. A `{NAME}` in it is filled from the login's own plain variables first; one that cannot be read is another
 * address. A login of a preset outside the table makes no such claim (`true`). Pure.
 */
export function standsAtPresetAddress(login: OpencodeLoginShape): boolean {
  const row = login.preset === undefined ? undefined : MAKER_ADDRESS[login.preset];
  if (row === undefined) return true;
  const rows = [login.env, login.claude?.env, login.codex?.env, login.copilot?.env].flatMap(env =>
    Object.entries(env ?? {}).map(([name, value]) => ({ name, kind: 'plain' as const, value })),
  );
  const plain = plainValuesOf(rows);
  const addresses = [
    ...rows.filter(variable => holdsAddress(variable.name)).map(variable => variable.value),
    login.codex?.codexProvider?.baseUrl ?? '',
    login.codexProvider?.baseUrl ?? '',
  ];
  return addresses.every(address => {
    if (address.length === 0) return true;
    const host = hostOfAddress(address, plain);
    return (
      host !== undefined &&
      row.hosts.some(own =>
        own.startsWith('.') ? /^https:/iu.test(address) && host.endsWith(own) : atOwnAddress(address, `https://${own}`),
      )
    );
  });
}

/** Every secret NAME the login sends to its own address(es): the references of its env, Claude, Codex and Copilot halves. */
const sentSecretNames = (login: OpencodeLoginShape): ReadonlySet<string> =>
  new Set(
    [login.env, login.claude?.env, login.codex?.env, login.copilot?.env].flatMap(env =>
      Object.values(env ?? {}).flatMap(value => secretReferencesIn(value) as readonly string[]),
    ),
  );

/**
 * Whether an `opencode:` half is the person's own choice at another address: EVERY reference of it names a secret that is NOT one the login
 * sends to its other tools (a half that mixes in the shared key is not). A half a preset wrote carries the SAME secret, so it is not a choice; the same key stored under two names looks like one.
 */
const halfIsAChoice = (login: OpencodeLoginShape): boolean => {
  const sent = sentSecretNames(login);
  const named = Object.values(login.opencode?.env ?? {}).flatMap(
    value => secretReferencesIn(value) as readonly string[],
  );
  // EVERY reference of the half is a secret of its own, and there is at least one: a half that mixes in the shared key would hand it on
  // with the rest.
  return named.length > 0 && named.every(name => !sent.has(name));
};

/**
 * THE ONE ANSWER to "what does this login give OpenCode?" — asked by the launch, the model list and the key rule, so they never differ.
 * The answers: a KEY (the login's own `opencode:` half — written by hand, the person's choice, address or no address — or, for a
 * login made before that half, the one key its preset maps), NO KEY (a mapped preset, nothing to take over), OTHER ADDRESS (no half
 * of its own choice, and the login stands at another address than its maker's: OpenCode always talks to the maker's own), and UNMAPPED
 * (any other login: it hands OpenCode the shared variables it always did). The address rule holds for EVERY maker in the table and
 * every key, also one held under the provider's own variable name.
 */
export type OpencodeKeyAnswer =
  | { readonly kind: 'key'; readonly env: Readonly<Record<string, string>> }
  | { readonly kind: 'no-key' }
  | { readonly kind: 'other-address' }
  | { readonly kind: 'unmapped' };

export function opencodeKeyAnswer(login: OpencodeLoginShape): OpencodeKeyAnswer {
  const mapped = login.preset === undefined ? undefined : PRESET_NATIVE_KEY[login.preset];
  if (login.opencode !== undefined)
    return !standsAtPresetAddress(login) && !halfIsAChoice(login)
      ? { kind: 'other-address' }
      : { kind: 'key', env: login.opencode.env ?? {} };
  if (!standsAtPresetAddress(login)) return { kind: 'other-address' };
  if (mapped === undefined) return { kind: 'unmapped' };
  // The explicit native reference comes FIRST (a login that already holds `ZHIPU_API_KEY` spends that one), then each sibling in order.
  for (const name of new Set([mapped.variable, ...mapped.from])) {
    const value = login.claude?.env?.[name] ?? login.env?.[name] ?? login.codex?.env?.[name];
    if (value !== undefined && keyReferenceIssue(mapped.variable, value, OPENCODE_HALF_KEY) === undefined)
      return { kind: 'key', env: { [mapped.variable]: value } };
  }
  return { kind: 'no-key' };
}

/** How a sentence names the maker of a login's preset. */
const makerOf = (login: OpencodeLoginShape): string => MAKER_ADDRESS[login.preset ?? '']?.maker ?? 'the maker';

/** Whether a login stands at another address than its preset's, and its opencode half (if any) is not a key of its own choice. */
export const opencodeAddressChanged = (login: OpencodeLoginShape): boolean =>
  opencodeKeyAnswer(login).kind === 'other-address';

/** The one sentence a launch says for such a login. */
export const opencodeAddressSentence = (login: OpencodeLoginShape): string =>
  `OpenCode uses ${makerOf(login)}'s own address, this login uses another one. To use OpenCode anyway, give its part a key of its own.`;

/** The same for a tool that talks to one maker alone and takes no key of its own (Deepseek's dsh). */
export const keyToolAddressSentence = (login: OpencodeLoginShape, tool: string): string =>
  `${tool} uses ${makerOf(login)}'s own address, this login uses another one. To use ${tool}, add a login at ${makerOf(login)}'s own address.`;

/**
 * Whether a login made for a preset that spends ONE provider key on several tools gives OpenCode none: no `opencode:` half and no
 * whole `${secret:NAME}` reference its preset maps (at the preset's own address; another address has its own answer and sentence). A
 * launch is refused for it (and its model list is empty) rather than started with nothing to sign in with.
 */
export const opencodeKeyMissing = (login: OpencodeLoginShape): boolean => opencodeKeyAnswer(login).kind === 'no-key';

/**
 * The provider variables OpenCode is given by a login: see {@link opencodeKeyAnswer}. `undefined` when the login gives OpenCode no
 * native provider key (no key, another address, or a preset the table does not map), so a model list and a launch agree on one fact.
 */
export function opencodeNativeEnv(login: OpencodeLoginShape): Readonly<Record<string, string>> | undefined {
  const answer = opencodeKeyAnswer(login);
  return answer.kind === 'key' ? answer.env : undefined;
}
