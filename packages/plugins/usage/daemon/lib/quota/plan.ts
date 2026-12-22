import type { CredentialPlacement, OutboundHttpRequest } from '@ferretry/core-vault/contract';
import { SECRET_REFERENCE_SOURCE } from '@ferretry/core-vault/contract';
import type { LoginList, ProviderPresetCatalog, ProviderQuotaSource } from '../../../contract/index.ts';
import {
  parseDeepseek,
  parseLitellm,
  parseMinimax,
  parseMoonshot,
  parseOpenRouter,
  parseVercel,
  parseZai,
  type QuotaParse,
} from './parse.ts';

export const QUOTA_TIMEOUT_MS = 8_000;
export const QUOTA_MAX_BYTES = 128 * 1_024;

/** One environment login as the quota reader needs it. `variables` hold plain values and `${secret:NAME}` references, never a value. */
export interface ProviderQuotaLogin {
  readonly id: string;
  readonly source: ProviderQuotaSource;
  readonly variables: Readonly<Record<string, string>>;
  /** The variable the preset's one secret variable names. */
  readonly keyVariable?: string;
  /** The secret the preset suggests: a one-CLI login of a two-CLI preset holds the same secret under its own half's variable. */
  readonly presetSecretName?: string;
  readonly codexBaseUrl?: string;
  /** A built-in preset's pairing of source and key is vouched for: it may name a host the login does not send to. */
  readonly builtIn: boolean;
  readonly unverified: boolean;
}

export interface ProviderQuotaPlan {
  /** The login variable whose whole value is the key's `${secret:NAME}`; the Vault resolves it, this module never holds it. */
  readonly variable: string;
  readonly hosts: readonly string[];
  readonly request: OutboundHttpRequest;
  readonly placement: CredentialPlacement;
  readonly parse: (payload: unknown, nowMs: number) => QuotaParse;
  readonly unverified: boolean;
}

export interface ProviderQuotaNoPlan {
  readonly reason: string;
}

type EndpointSource = Exclude<ProviderQuotaSource, 'transcript-pricing' | 'none'>;
type Env = Readonly<Record<string, string>>;

/** The environment logins Logins lists, built for the reader: harness sign-ins have no quota endpoint. */
export function providerQuotaLogins(list: LoginList, presets: ProviderPresetCatalog): readonly ProviderQuotaLogin[] {
  return list.logins.flatMap(login => {
    const environment = login.environment;
    if (login.store !== 'environment' || environment === undefined) return [];
    const preset = presets.presets.find(candidate => candidate.id === environment.preset?.id);
    const variables: Record<string, string> = {};
    for (const variable of environment.variables) {
      if (variable.kind === 'plain') variables[variable.name] = variable.value;
      else if (variable.kind === 'secret' && variable.secrets.length === 1)
        variables[variable.name] = `\${secret:${variable.secrets[0]}}`;
    }
    const keyed = preset?.variables.find(variable => variable.kind === 'secret');
    return [
      {
        id: login.id,
        source: environment.quotaSource,
        variables,
        keyVariable: keyed?.name,
        presetSecretName: keyed?.secret,
        codexBaseUrl: environment.codexProvider?.baseUrl,
        builtIn: preset?.origin === 'built-in',
        unverified: (preset?.unverified.length ?? 0) > 0,
      },
    ];
  });
}

/** `https://`, or plain `http://` only to this machine: where a key may be sent at all. */
const safeUrl = (value: string): URL | undefined => {
  if (value.includes('$')) return undefined;
  try {
    const url = new URL(value);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url : undefined;
  } catch {
    return undefined;
  }
};

const BEARER: CredentialPlacement = { header: 'authorization', scheme: 'Bearer' };
const MOONSHOT_MAINLAND = 'api.moonshot.cn';

const baseUrlOf = (env: Env): URL | undefined => {
  const url = safeUrl(env.ANTHROPIC_BASE_URL ?? '');
  return url?.username === '' && url.password === '' ? url : undefined;
};

const hostsOf = (env: Env): Set<string> =>
  new Set(Object.values(env).flatMap(value => safeUrl(value)?.host.toLowerCase() ?? []));

const moonshotHost = (env: Env): string =>
  baseUrlOf(env)?.host === MOONSHOT_MAINLAND || hostsOf(env).has(MOONSHOT_MAINLAND)
    ? MOONSHOT_MAINLAND
    : 'api.moonshot.ai';

interface Endpoint {
  readonly url: (env: Env) => string | ProviderQuotaNoPlan;
  readonly placement?: CredentialPlacement;
  readonly parse: (payload: unknown, nowMs: number, host: string) => QuotaParse;
  /** Known from community sources rather than the provider's own documentation. */
  readonly unverified?: true;
}

const ENDPOINTS: Readonly<Record<EndpointSource, Endpoint>> = {
  'zai-coding-plan': {
    url: () => 'https://api.z.ai/api/monitor/usage/quota/limit',
    placement: { header: 'authorization' }, // the community tools that found this endpoint send the bare key
    parse: payload => parseZai(payload),
    unverified: true,
  },
  'minimax-token-plan': {
    url: () => 'https://www.minimax.io/v1/token_plan/remains',
    parse: (payload, nowMs) => parseMinimax(payload, nowMs),
    unverified: true,
  },
  'deepseek-balance': { url: () => 'https://api.deepseek.com/user/balance', parse: payload => parseDeepseek(payload) },
  'moonshot-balance': {
    url: env => `https://${moonshotHost(env)}/v1/users/me/balance`,
    parse: (payload, _nowMs, host) => parseMoonshot(payload, host === MOONSHOT_MAINLAND ? 'CNY' : 'USD'),
  },
  'openrouter-key': { url: () => 'https://openrouter.ai/api/v1/key', parse: payload => parseOpenRouter(payload) },
  'litellm-key-info': {
    url: env => {
      const base = baseUrlOf(env);
      return base === undefined
        ? { reason: 'This login has no plain ANTHROPIC_BASE_URL to ask its proxy at.' }
        : `${base.origin}/key/info`;
    },
    parse: payload => parseLitellm(payload),
    unverified: true,
  },
  'vercel-credits': {
    url: () => 'https://ai-gateway.vercel.sh/v1/credits',
    parse: payload => parseVercel(payload),
    unverified: true,
  },
};

export const hasQuotaEndpoint = (source: ProviderQuotaSource): source is EndpointSource => source in ENDPOINTS;

const WHOLE_REFERENCE = new RegExp(`^${SECRET_REFERENCE_SOURCE}$`, 'u');
const parentDomain = (host: string): string => {
  const labels = host.split('.');
  return labels.length > 2 ? labels.slice(1).join('.') : host;
};

/** The variable that carries the login's key (the preset's, else the only whole secret reference) and its reference. */
function keyOf(login: ProviderQuotaLogin): { readonly variable: string; readonly reference: string } | undefined {
  const env = login.variables;
  const whole = Object.entries(env).filter(([, value]) => WHOLE_REFERENCE.test(value));
  const named = login.keyVariable ?? (whole.length === 1 ? whole[0]?.[0] : undefined);
  if (named === undefined) return undefined;
  if (env[named] !== undefined)
    return WHOLE_REFERENCE.test(env[named]) ? { variable: named, reference: env[named] } : undefined;
  // A Codex-only login of a two-CLI preset holds the preset's secret under its own half's variable.
  const reference = login.presetSecretName === undefined ? undefined : `\${secret:${login.presetSecretName}}`;
  const variable = Object.entries(env).find(([, value]) => value === reference)?.[0];
  return variable === undefined || reference === undefined || !WHOLE_REFERENCE.test(reference)
    ? undefined
    : { variable, reference };
}

/** The one endpoint read for this login, or the sentence that says why there is none. The key goes only to its own provider. */
export function planProviderQuota(login: ProviderQuotaLogin): ProviderQuotaPlan | ProviderQuotaNoPlan {
  if (!hasQuotaEndpoint(login.source)) return { reason: 'This provider has no quota endpoint.' };
  const endpoint = ENDPOINTS[login.source];
  const key = keyOf(login);
  if (key === undefined) {
    return {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the sentence names the reference syntax `${secret:NAME}`
      reason: 'This login’s key is not a single ${secret:NAME}, so Ferretry cannot tell which key to ask with.',
    };
  }
  const url = endpoint.url(login.variables);
  if (typeof url !== 'string') return url;
  const host = new URL(url).host.toLowerCase();
  const own = hostsOf(login.variables);
  const codex = login.codexBaseUrl?.includes('{') ? undefined : safeUrl(login.codexBaseUrl ?? '');
  if (codex !== undefined) own.add(codex.host.toLowerCase());
  const related = [...own].some(candidate => candidate === host || parentDomain(candidate) === parentDomain(host));
  if (!related && !login.builtIn) {
    return {
      reason: `Reading this quota would send the key to ${host}, which is not where this login sends it, so it is not read.`,
    };
  }
  return {
    variable: key.variable,
    hosts: [host],
    placement: endpoint.placement ?? BEARER,
    parse: (payload, nowMs) => endpoint.parse(payload, nowMs, host),
    unverified: endpoint.unverified === true,
    request: {
      method: 'GET',
      url,
      headers: { accept: 'application/json' },
      timeoutMs: QUOTA_TIMEOUT_MS,
      maxResponseBytes: QUOTA_MAX_BYTES,
    },
  };
}
