/**
 * THE MAKERS AND THEIR OWN HOSTS: one table for every place that asks whether an address of a login is its maker's own. OpenCode reads a
 * maker's key variable and always talks to that maker's own address (the pinned 2.4.5 reads no base address from a variable), Deepseek's
 * dsh talks to DeepSeek alone, and a preset writes the maker's address into each tool's half. A `*` is one label of a host (a resource's
 * or a region's name), never more. A unit row walks every built-in preset: one that gives OpenCode a key it reads must have its row here,
 * and must stand at it as it is made. Pure.
 */
import { isBaseAddressName } from '@ferretry/std';
import { hostOfAddress, plainValuesOf } from './maker-address.ts';
import type { LoginEnvironmentVariable } from './wire.ts';

interface MakerRow {
  readonly maker: string;
  readonly hosts: readonly string[];
  /** The first words of the maker's own variables, beside the tools' ({@link TOOL_WORDS}): what an address of ITS name begins with. */
  readonly words: readonly string[];
  /**
   * The hosts OpenCode's shop for this maker really talks to, when that is fewer than `hosts` (models-dev.json names them: the shop's
   * `api`). OpenCode always talks to ITS host and reads its key from the same variable whatever address a login holds, so for OpenCode
   * "the maker's own address" is only these; the tools' halves and the pages keep every host of `hosts`. A maker with two hosts needs this
   * fact (that "one key opens both" is not verified, and a China side has accounts and keys of its own); a unit row holds that EVERY maker
   * with an OpenCode half has exactly ONE host here or in `hosts`, and the one models-dev.json names for its shop when it holds the shop.
   * Absent: `hosts` is the one host.
   */
  readonly opencodeHosts?: readonly string[];
}

const MAKERS: Readonly<Record<string, MakerRow>> = {
  'zai-glm': { maker: 'Z.ai', hosts: ['api.z.ai'], words: ['ZAI', 'ZHIPU', 'ZHIPUAI'] },
  'qwen-coding-plan': {
    maker: 'Alibaba Cloud',
    hosts: ['coding-intl.dashscope.aliyuncs.com'],
    words: ['DASHSCOPE', 'ALIBABA', 'QWEN'],
  },
  'anthropic-api-key': { maker: 'Anthropic', hosts: ['api.anthropic.com'], words: [] },
  'amazon-bedrock-api-key': {
    maker: 'Amazon Bedrock',
    hosts: ['bedrock-runtime.*.amazonaws.com', 'bedrock-runtime-fips.*.amazonaws.com'],
    words: ['AWS', 'BEDROCK'],
  },
  'microsoft-foundry-api-key': {
    maker: 'Microsoft Foundry',
    hosts: ['*.services.ai.azure.com'],
    words: ['AZURE', 'FOUNDRY'],
  },
  'azure-openai': { maker: 'Azure OpenAI', hosts: ['*.openai.azure.com'], words: ['AZURE'] },
  'openai-api-key': { maker: 'OpenAI', hosts: ['api.openai.com'], words: [] },
  deepseek: { maker: 'DeepSeek', hosts: ['api.deepseek.com'], words: ['DEEPSEEK'] },
  // The .cn and the .com host are the makers' China sides, with accounts and keys of their own: OpenCode's shops (moonshotai,
  // minimax-coding-plan) talk to the .ai and the .io host only.
  kimi: {
    maker: 'Kimi',
    hosts: ['api.moonshot.ai', 'api.moonshot.cn'],
    opencodeHosts: ['api.moonshot.ai'],
    words: ['KIMI', 'MOONSHOT'],
  },
  minimax: {
    maker: 'MiniMax',
    hosts: ['api.minimax.io', 'api.minimaxi.com'],
    opencodeHosts: ['api.minimax.io'],
    words: ['MINIMAX'],
  },
  mistral: { maker: 'Mistral', hosts: ['api.mistral.ai'], words: ['MISTRAL'] },
  openrouter: { maker: 'OpenRouter', hosts: ['openrouter.ai'], words: ['OPENROUTER'] },
  // models.dev names `inference.baseten.co` for OpenCode's shop (read on 2026-12-28); that one key opens the api host as well is not verified.
  baseten: {
    maker: 'Baseten',
    hosts: ['inference.baseten.co', 'api.baseten.co'],
    opencodeHosts: ['inference.baseten.co'],
    words: ['BASETEN'],
  },
  // One host each; the checked-in models-dev.json holds none of these four shops, the public models.dev names (read on 2026-12-28):
  // fireworks-ai `api.fireworks.ai`, novita-ai `api.novita.ai`, synthetic `api.synthetic.new`, and for Mistral no `api` (its own SDK's host).
  fireworks: { maker: 'Fireworks', hosts: ['api.fireworks.ai'], words: ['FIREWORKS'] },
  novita: { maker: 'Novita', hosts: ['api.novita.ai'], words: ['NOVITA'] },
  synthetic: { maker: 'Synthetic', hosts: ['api.synthetic.new'], words: ['SYNTHETIC'] },
  together: { maker: 'Together AI', hosts: ['api.together.ai', 'api.together.xyz'], words: ['TOGETHER'] },
  deepinfra: { maker: 'DeepInfra', hosts: ['api.deepinfra.com'], words: ['DEEPINFRA'] },
  friendli: { maker: 'FriendliAI', hosts: ['api.friendli.ai'], words: ['FRIENDLI', 'FRIENDLIAI'] },
};

const rowOf = (preset: string | undefined) => (preset === undefined ? undefined : MAKERS[preset]);

/** Whether the table knows the maker of this preset. A login of any other preset, or of none, makes no claim about an address. */
export const hasMaker = (preset: string | undefined): boolean => rowOf(preset) !== undefined;

/** The first words of the tools' own variables: an address under one of them is read by a tool. */
const TOOL_WORDS: readonly string[] = ['ANTHROPIC', 'CLAUDE', 'OPENAI', 'CODEX', 'COPILOT'];

/**
 * Amazon's own names for another address: for every service, or for the one that answers a model (AWS SDK reference, "Service-specific
 * endpoints"). One for another service (`AWS_ENDPOINT_URL_S3`) takes no model key.
 */
const AWS_ENDPOINT = /^AWS_ENDPOINT_URL(?:_BEDROCK(?:_RUNTIME)?)?$/u;

/**
 * Whether a variable of a login holds an address its key is sent to. By its shape (`…BASE_URL`, `…API_BASE`), and at a maker of the
 * table also by its first word: only a name a tool or this maker reads counts, so a `DATABASE_URL` or a `JIRA_BASE_URL` for the commands
 * a ferret runs is none. A login of no maker says where it stands by any such name. A proxy or a telemetry address is never one.
 */
export const holdsAddress = (name: string, preset: string | undefined): boolean => {
  if (
    !isBaseAddressName(name) &&
    !/API_BASE$/iu.test(name) &&
    !(rowOf(preset) !== undefined && AWS_ENDPOINT.test(name))
  )
    return false;
  const maker = rowOf(preset);
  const word = (name.split('_')[0] ?? '').toUpperCase();
  return maker === undefined || TOOL_WORDS.includes(word) || maker.words.includes(word);
};

/**
 * The host of every address a login holds, `null` for one that cannot be read: each address variable of any half, row by row (two
 * halves may name one variable with two values), and its Codex provider's. An empty one is no address. `preset` is the BUILT-IN preset
 * it was made from, if any: a machine's own preset of the same name is no maker.
 */
export function loginAddressHosts(
  variables: readonly LoginEnvironmentVariable[],
  codexBaseUrl: string | undefined,
  preset?: string,
): readonly (string | null)[] {
  const plain = plainValuesOf(variables);
  const written = variables
    .filter(variable => holdsAddress(variable.name, preset))
    .map(variable => (variable.kind === 'plain' ? variable.value : null));
  return [...written, codexBaseUrl ?? '']
    .filter(address => address === null || address.trim() !== '')
    .map(address => (address === null ? null : (hostOfAddress(address, plain) ?? null)));
}

/**
 * Whether a saved key is named after the maker of this preset (`DEEPSEEK_API_KEY_2`, and behind a tool's word
 * `ANTHROPIC_FOUNDRY_API_KEY`), so a page may offer it for that maker without a word of warning. A maker with no words of its
 * own in the table is asked by its name. No maker: nothing is.
 */
export const namedAfterMaker = (name: string, preset: string | undefined): boolean => {
  const row = rowOf(preset);
  if (row === undefined) return false;
  const words = row.words.length > 0 ? row.words : [(row.maker.split(' ')[0] ?? '').toUpperCase()];
  const [first = '', second = ''] = name.toUpperCase().split('_');
  return words.includes(first) || (TOOL_WORDS.includes(first) && words.includes(second));
};

/** How a sentence names the maker of a preset. */
export const makerName = (preset: string | undefined): string => rowOf(preset)?.maker ?? 'the maker';

/** Label by label: a `*` stands for exactly one label, and the whole host is compared, never a part of the text. */
const isHost = (host: string, own: string): boolean => {
  const labels = host.split('.');
  const wanted = own.split('.');
  return labels.length === wanted.length && wanted.every((label, at) => label === '*' || label === labels[at]);
};

/** Whether `address` is at one of `hosts`, over https. */
const atOneOf = (
  hosts: readonly string[] | undefined,
  address: string,
  plain: Readonly<Record<string, string>>,
): boolean => {
  const host = hostOfAddress(address, plain);
  return host !== undefined && /^\s*https:/iu.test(address) && (hosts?.some(own => isHost(host, own)) ?? false);
};

/**
 * Whether `address` is at one of the maker's own hosts, over https at the usual port. A `{NAME}` in it is filled from the login's own
 * plain values first; an address that cannot be read (a `${secret:…}`, a name and password in it, text) is another address.
 */
export function atMakerHost(
  preset: string | undefined,
  address: string,
  plain: Readonly<Record<string, string>>,
): boolean {
  return atOneOf(rowOf(preset)?.hosts, address, plain);
}

/**
 * The same question for OpenCode: whether `address` is at a host OpenCode really talks to for this maker. OpenCode's half carries no
 * address, so a login at a maker's other host (a China side) must not hand it the key.
 */
export function atOpencodeHost(
  preset: string | undefined,
  address: string,
  plain: Readonly<Record<string, string>>,
): boolean {
  const row = rowOf(preset);
  return atOneOf(row?.opencodeHosts ?? row?.hosts, address, plain);
}
