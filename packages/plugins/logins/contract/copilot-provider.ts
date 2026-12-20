/**
 * THE RULES OF A `copilot:` HALF — what a login file, a preset and a Copilot launch all agree on (docs/provider-presets.md
 * § GitHub Copilot on your own provider). One owner, so a login a person writes by hand and one a preset builds are judged by the
 * same sentences, and the launch reserves exactly the variables this file names.
 *
 * A half sets four variables and no other: the provider type, the address and the model as PLAIN values, and the key ONLY as one
 * `${secret:NAME}` reference that is the whole value (use, never read: docs/secrets.md). The address is HTTPS, or HTTP to this
 * machine, and carries no password. `COPILOT_MODEL` is a plain selector, never a reference or free text.
 *
 * The key rule (`keyReferenceIssue`) and the address rule (`baseUrlIssue`) are the shared helpers: the `opencode:` half
 * (`opencode-provider.ts`) reuses them by naming its own variables. Pure: no IO.
 */
import { secretReference, secretReferencesIn } from '@ferretry/core-vault/contract';

/** The provider types Copilot CLI accepts for `COPILOT_PROVIDER_TYPE`. */
export const COPILOT_PROVIDER_TYPES = ['openai', 'azure', 'anthropic'] as const;

/** The four variables a `copilot:` half may set, and the only provider variables a login may hand a Copilot launch. */
export const COPILOT_PROVIDER_ENV = {
  type: 'COPILOT_PROVIDER_TYPE',
  baseUrl: 'COPILOT_PROVIDER_BASE_URL',
  apiKey: 'COPILOT_PROVIDER_API_KEY',
  model: 'COPILOT_MODEL',
} as const;

/** The allowlist, in the order a person reads it. */
export const COPILOT_HALF_NAMES: readonly string[] = [
  COPILOT_PROVIDER_ENV.type,
  COPILOT_PROVIDER_ENV.baseUrl,
  COPILOT_PROVIDER_ENV.apiKey,
  COPILOT_PROVIDER_ENV.model,
];

/** A model as Copilot takes it: a plain id, which may carry a provider prefix (`glm/glm-5.4`, `accounts/x/models/y`). */
export const COPILOT_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,100}$/u;

/** Hosts that are this machine: plain HTTP is allowed to these and to nothing else. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Why `value` is not an address a half may name, or `undefined`: HTTPS, or HTTP to this machine, and no password in it. */
export function baseUrlIssue(value: string): string | undefined {
  const url = URL.parse(value);
  if (url === null || !['https:', 'http:'].includes(url.protocol)) return 'is not an http(s) address';
  if (url.username !== '' || url.password !== '') return 'carries a password: keep the key in the secret store';
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname))
    return 'is plain HTTP to another machine: use https://';
  return undefined;
}

/** The sentence a value of the half's `name` breaks (a PLAIN value; the key is judged by {@link keyReferenceIssue}), or `undefined`. */
export function copilotValueIssue(name: string, value: string): string | undefined {
  if (secretReferencesIn(value).length > 0 || value.includes('${'))
    return `${name} in "copilot:" is a plain value: a secret reference belongs only in ${COPILOT_PROVIDER_ENV.apiKey}`;
  switch (name) {
    case COPILOT_PROVIDER_ENV.type:
      return (COPILOT_PROVIDER_TYPES as readonly string[]).includes(value)
        ? undefined
        : `${name} in "copilot:" is not a provider type; GitHub Copilot takes ${COPILOT_PROVIDER_TYPES.slice(0, -1).join(', ')} or ${COPILOT_PROVIDER_TYPES.at(-1)}`;
    case COPILOT_PROVIDER_ENV.baseUrl: {
      const issue = baseUrlIssue(value);
      return issue === undefined ? undefined : `${name} in "copilot:" ${issue}`;
    }
    case COPILOT_PROVIDER_ENV.model:
      return COPILOT_MODEL_ID.test(value) ? undefined : `${name} in "copilot:" is not a plain model id`;
    default:
      return `${name} in "copilot:" is not a variable the half takes`;
  }
}

/** Why `value` is not a key a half may hold: exactly ONE `${secret:NAME}` reference and nothing around it (a literal "none" is refused). */
export function keyReferenceIssue(name: string, value: string, half = 'copilot'): string | undefined {
  const [only] = secretReferencesIn(value);
  return only !== undefined && secretReferencesIn(value).length === 1 && value === secretReference(only)
    ? undefined
    : `${name} in "${half}:" is written as exactly one secret reference, like \${secret:ZAI_API_KEY}, never a value`;
}

/**
 * The sentence one variable of a half breaks: its NAME against the allowlist, then its VALUE (`undefined` when it has none yet, as
 * a preset's variable the person fills in), or `undefined` when it is fine.
 */
export function copilotVariableIssue(name: string, value: string | undefined): string | undefined {
  if (!COPILOT_HALF_NAMES.includes(name))
    return name.startsWith('COPILOT_')
      ? `${name} is not a variable the "copilot:" half takes; it sets ${COPILOT_HALF_NAMES.join(', ')} only`
      : `the "copilot:" half sets GitHub Copilot variables only (COPILOT_…); ${name} belongs in another half`;
  if (value === undefined) return undefined;
  return name === COPILOT_PROVIDER_ENV.apiKey ? keyReferenceIssue(name, value) : copilotValueIssue(name, value);
}

/** Every sentence a `copilot:` half's variables break: the allowlist, the key as an exact reference, plain selectors, a safe address. */
export function copilotEnvIssues(env: Readonly<Record<string, string>>): readonly string[] {
  return Object.entries(env).flatMap(([name, value]) => copilotVariableIssue(name, value) ?? []);
}
