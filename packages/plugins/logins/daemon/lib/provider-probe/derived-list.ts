/**
 * The model-list read of a login made from NO preset (a keys-only add: a base URL and a key, nothing else it can be
 * tested by). A preset says how its provider is tested; without one the only safe address is the login's own.
 *
 * The request is one `GET` of the provider family's list path under the login's OWN base URL, the key placed on it as
 * the login itself sends it: Anthropic-style (`ANTHROPIC_BASE_URL`, which the CLI appends `/v1/messages` to) lists at
 * `<base>/v1/models`, OpenAI-style (`OPENAI_BASE_URL`, which already ends `/v1`) at `<base>/models`. So:
 *
 * - the host is the host of the login's own base URL, never another one (the rule of `plan.ts`);
 * - the address is `https://`, or plain `http://` to this machine only (`isCredentialSafeUrl`, as a preset's Test), with
 *   no name or password in it and no `$` in it;
 * - the key is a whole `${secret:NAME}` held by the variable that pairs with the base URL variable, and no other;
 * - the same time and size bounds as every other Test.
 *
 * `undefined` when the login names no such pair: there is no way to ask, and the list stays `unavailable`. Pure.
 */
import type { Credential } from '../shared/credential.ts';
import { credentialVariables } from '../shared/halves.ts';
import { isCredentialSafeUrl } from '../shared/environment.ts';
import type { SecretName } from '@ferretry/core-vault/contract';
import {
  PROVIDER_PROBE_MAX_BYTES,
  PROVIDER_PROBE_TIMEOUT_MS,
  WHOLE_REFERENCE,
  type ProviderProbePlan,
} from './plan.ts';

/** How one provider family lists its models: the base variable, the path under it, and the variables a key rides in. */
interface Family {
  readonly base: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly keys: readonly { readonly variable: string; readonly header: string; readonly scheme?: string }[];
}

const FAMILIES: readonly Family[] = [
  {
    base: 'ANTHROPIC_BASE_URL',
    path: '/v1/models',
    headers: { 'anthropic-version': '2023-06-01' },
    keys: [
      { variable: 'ANTHROPIC_AUTH_TOKEN', header: 'authorization', scheme: 'Bearer' },
      { variable: 'ANTHROPIC_API_KEY', header: 'x-api-key' },
    ],
  },
  {
    base: 'OPENAI_BASE_URL',
    path: '/models',
    headers: {},
    keys: [{ variable: 'OPENAI_API_KEY', header: 'authorization', scheme: 'Bearer' }],
  },
];

/** The model-list request a preset-less environment login can make from its own address and key, if it has both. */
export function planDerivedModelList(credential: Credential): ProviderProbePlan | undefined {
  if (credential.store !== 'environment' || credential.preset !== undefined) return undefined;
  const env = credentialVariables(credential);
  for (const family of FAMILIES) {
    const base = env[family.base];
    if (base === undefined || base.includes('$') || !isCredentialSafeUrl(base)) continue;
    const parsed = new URL(base);
    if (parsed.username !== '' || parsed.password !== '') continue;
    for (const key of family.keys) {
      const whole = WHOLE_REFERENCE.exec(env[key.variable] ?? '');
      if (whole === null) continue;
      return {
        kind: 'authorized',
        secretName: whole[1] as SecretName,
        hosts: [parsed.host.toLowerCase()],
        spends: 'nothing',
        placement: { header: key.header, ...(key.scheme === undefined ? {} : { scheme: key.scheme }) },
        request: {
          method: 'GET',
          url: `${base.replace(/\/+$/u, '')}${family.path}`,
          headers: { accept: 'application/json', ...family.headers },
          timeoutMs: PROVIDER_PROBE_TIMEOUT_MS,
          maxResponseBytes: PROVIDER_PROBE_MAX_BYTES,
        },
      };
    }
  }
  return undefined;
}
