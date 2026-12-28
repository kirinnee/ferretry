/**
 * Logins as the quota reader receives them (`ProviderQuotaLogin`), built the way `providerQuotaLogins` builds them from what
 * Logins publishes. The presets here are the facts each built-in preset ships that the quota reader uses: where its quota is
 * read, which variable carries the key and what the preset suggests that secret be called.
 */
import type { ProviderQuotaSource } from '../../../../contract/index.ts';
import { type LoginEnvironmentVariable, loginAddressHosts } from '@ferretry/plugin-logins/contract';
import type { ProviderQuotaLogin } from '../../../../daemon/lib/usage/provider-quota/plan.ts';

export interface TestPreset {
  readonly id: string;
  readonly origin: 'built-in' | 'file';
  readonly quotaSource: ProviderQuotaSource;
  /** The variable the preset's Test sends the key from; absent: the preset names none. */
  readonly keyVariable?: string;
  readonly secretName?: string;
  /** The hosts the maker is at, as the preset's own words give them. */
  readonly makerHosts?: readonly string[];
  readonly unverified: boolean;
  /** Set to `{ kind: 'none' }` to make the preset name no key variable. */
  readonly test?: { readonly kind: string; readonly reason?: string };
}

const PRESETS: readonly TestPreset[] = [
  {
    id: 'zai-glm',
    origin: 'built-in',
    makerHosts: ['api.z.ai', 'open.bigmodel.cn'],
    quotaSource: 'zai-coding-plan',
    keyVariable: 'ANTHROPIC_AUTH_TOKEN',
    secretName: 'ZAI_API_KEY',
    unverified: true,
  },
  {
    id: 'deepseek',
    origin: 'built-in',
    makerHosts: ['api.deepseek.com'],
    quotaSource: 'deepseek-balance',
    keyVariable: 'ANTHROPIC_AUTH_TOKEN',
    secretName: 'DEEPSEEK_API_KEY',
    unverified: false,
  },
  {
    id: 'kimi',
    origin: 'built-in',
    makerHosts: ['api.moonshot.ai', 'api.moonshot.cn'],
    quotaSource: 'moonshot-balance',
    keyVariable: 'ANTHROPIC_AUTH_TOKEN',
    secretName: 'MOONSHOT_API_KEY',
    unverified: false,
  },
  {
    id: 'vercel-ai-gateway',
    origin: 'built-in',
    makerHosts: ['ai-gateway.vercel.sh'],
    quotaSource: 'vercel-credits',
    keyVariable: 'ANTHROPIC_AUTH_TOKEN',
    secretName: 'AI_GATEWAY_API_KEY',
    unverified: true,
  },
  {
    id: 'litellm',
    origin: 'built-in',
    quotaSource: 'litellm-key-info',
    keyVariable: 'ANTHROPIC_AUTH_TOKEN',
    secretName: 'LITELLM_API_KEY',
    unverified: true,
  },
  {
    id: 'minimax',
    origin: 'built-in',
    makerHosts: ['api.minimax.io', 'api.minimaxi.com'],
    quotaSource: 'minimax-token-plan',
    keyVariable: 'ANTHROPIC_API_KEY',
    secretName: 'MINIMAX_API_KEY',
    unverified: false,
  },
  {
    id: 'openrouter',
    origin: 'built-in',
    makerHosts: ['openrouter.ai'],
    quotaSource: 'openrouter-key',
    keyVariable: 'ANTHROPIC_AUTH_TOKEN',
    secretName: 'OPENROUTER_API_KEY',
    unverified: false,
  },
  {
    id: 'anthropic-api-key',
    origin: 'built-in',
    makerHosts: ['api.anthropic.com'],
    quotaSource: 'transcript-pricing',
    keyVariable: 'ANTHROPIC_API_KEY',
    secretName: 'ANTHROPIC_API_KEY',
    unverified: false,
  },
  { id: 'ollama-codex', origin: 'built-in', quotaSource: 'none', unverified: true },
];

export const preset = (id: string): TestPreset => PRESETS.find(entry => entry.id === id) as TestPreset;

interface HalfInput {
  readonly env?: Readonly<Record<string, string>>;
  readonly codexProvider?: {
    readonly id?: string;
    readonly name?: string;
    readonly keyVariable?: string;
    readonly baseUrl?: string;
  };
}
export interface LoginInput extends HalfInput {
  readonly harness?: string;
  readonly claude?: HalfInput;
  readonly codex?: HalfInput;
}

/** The rows Logins publishes for one half: a value with a secret in it is never shown. */
const rowsOf = (env: Readonly<Record<string, string>> | undefined): readonly LoginEnvironmentVariable[] =>
  Object.entries(env ?? {}).map(([name, value]) =>
    value.includes('${') ? { name, kind: 'secret', secrets: ['A'], set: true } : { name, kind: 'plain', value },
  );

/** A login as the reader gets it: its variables merged across halves, its Codex provider's address, and its preset's facts. */
export function login(id: string, input: LoginInput, from: TestPreset | undefined): ProviderQuotaLogin {
  const variables = { ...input.env, ...input.claude?.env, ...input.codex?.env };
  const codexBaseUrl = input.codexProvider?.baseUrl ?? input.codex?.codexProvider?.baseUrl;
  const keyed = from?.test?.kind === 'none' ? undefined : from?.keyVariable;
  return {
    id,
    source: from?.quotaSource ?? 'transcript-pricing',
    variables,
    ...(keyed === undefined ? {} : { keyVariable: keyed }),
    ...(from?.secretName === undefined ? {} : { presetSecretName: from.secretName }),
    ...(codexBaseUrl === undefined ? {} : { codexBaseUrl }),
    builtIn: from?.origin === 'built-in',
    makerHosts: from?.makerHosts ?? [],
    addresses: loginAddressHosts(
      [input.env, input.claude?.env, input.codex?.env].flatMap(rowsOf),
      codexBaseUrl,
      from?.origin === 'built-in' ? from.id : undefined,
    ),
    unverified: from?.unverified ?? false,
    agent: `${id}-agent`,
  };
}
