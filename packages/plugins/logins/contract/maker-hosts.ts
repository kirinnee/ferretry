/**
 * THE MAKERS AND THEIR OWN HOSTS: one table for every place that asks whether an address of a login is its maker's own. OpenCode reads a
 * maker's key variable and always talks to that maker's own address (the pinned 2.4.5 reads no base address from a variable), Deepseek's
 * dsh talks to DeepSeek alone, and a preset writes the maker's address into each tool's half. A `*` is one label of a host (a resource's
 * or a region's name), never more. A unit row walks every built-in preset: one that gives OpenCode a key it reads must have its row here,
 * and must stand at it as it is made. Pure.
 */
import { hostOfAddress } from './maker-address.ts';

const MAKERS: Readonly<Record<string, { readonly maker: string; readonly hosts: readonly string[] }>> = {
  'zai-glm': { maker: 'Z.ai', hosts: ['api.z.ai'] },
  'qwen-coding-plan': { maker: 'Alibaba Cloud', hosts: ['coding-intl.dashscope.aliyuncs.com'] },
  'anthropic-api-key': { maker: 'Anthropic', hosts: ['api.anthropic.com'] },
  'amazon-bedrock-api-key': {
    maker: 'Amazon Bedrock',
    hosts: ['bedrock-runtime.*.amazonaws.com', 'bedrock-runtime-fips.*.amazonaws.com'],
  },
  'microsoft-foundry-api-key': { maker: 'Microsoft Foundry', hosts: ['*.services.ai.azure.com'] },
  'azure-openai': { maker: 'Azure OpenAI', hosts: ['*.openai.azure.com'] },
  'openai-api-key': { maker: 'OpenAI', hosts: ['api.openai.com'] },
  deepseek: { maker: 'DeepSeek', hosts: ['api.deepseek.com'] },
  kimi: { maker: 'Kimi', hosts: ['api.moonshot.ai', 'api.moonshot.cn'] },
  minimax: { maker: 'MiniMax', hosts: ['api.minimax.io', 'api.minimaxi.com'] },
  mistral: { maker: 'Mistral', hosts: ['api.mistral.ai'] },
  openrouter: { maker: 'OpenRouter', hosts: ['openrouter.ai'] },
  baseten: { maker: 'Baseten', hosts: ['inference.baseten.co', 'api.baseten.co'] },
  fireworks: { maker: 'Fireworks', hosts: ['api.fireworks.ai'] },
  novita: { maker: 'Novita', hosts: ['api.novita.ai'] },
  synthetic: { maker: 'Synthetic', hosts: ['api.synthetic.new'] },
  together: { maker: 'Together AI', hosts: ['api.together.ai', 'api.together.xyz'] },
  deepinfra: { maker: 'DeepInfra', hosts: ['api.deepinfra.com'] },
  friendli: { maker: 'FriendliAI', hosts: ['api.friendli.ai'] },
};

const rowOf = (preset: string | undefined) => (preset === undefined ? undefined : MAKERS[preset]);

/** Whether the table knows the maker of this preset. A login of any other preset, or of none, makes no claim about an address. */
export const hasMaker = (preset: string | undefined): boolean => rowOf(preset) !== undefined;

/** How a sentence names the maker of a preset. */
export const makerName = (preset: string | undefined): string => rowOf(preset)?.maker ?? 'the maker';

/** Label by label: a `*` stands for exactly one label, and the whole host is compared, never a part of the text. */
const isHost = (host: string, own: string): boolean => {
  const labels = host.split('.');
  const wanted = own.split('.');
  return labels.length === wanted.length && wanted.every((label, at) => label === '*' || label === labels[at]);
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
  const host = hostOfAddress(address, plain);
  return (
    host !== undefined && /^\s*https:/iu.test(address) && (rowOf(preset)?.hosts.some(own => isHost(host, own)) ?? false)
  );
}
