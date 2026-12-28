/**
 * THE LAUNCH FLAGS OF A CODEX LOGIN THAT HAS ITS OWN MODEL PROVIDER AND KEY (docs/provider-presets.md), in ONE place: the runtime's
 * wrapper and a ferret's start both build them here, so the two can never disagree (`opencode-provider.ts` and `copilot-provider.ts`
 * are the same kind of file for their tools). Pure: strings in, strings out.
 *
 * The key is NEVER among the flags: `env_key` names the variable, and the value reaches Codex only through its environment.
 */
import type { z } from 'zod';
import type { CodexProviderSchema, EnvironmentLoginTemplate } from './wire.ts';

type CodexProvider = z.infer<typeof CodexProviderSchema>;

/** The one `wire_api` Codex accepts: `chat` was removed in 2026 (docs/provider-presets.md). */
const CODEX_WIRE_API = 'responses' as const;

/** A `{VARIABLE}` placeholder in a base URL, filled from the login's own plain variables at launch. */
export const PROVIDER_URL_PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/gu;

/** The placeholders a template names, in order of first appearance. */
export function templatePlaceholders(template: string): readonly string[] {
  return [...new Set([...template.matchAll(PROVIDER_URL_PLACEHOLDER)].map(match => match[1] as string))];
}

/** A TOML basic string. JSON's escapes are a subset TOML reads the same way. */
const tomlString = (value: string): string => JSON.stringify(value);

/** A dotted-key segment Codex splits on `.`: a bare key when it can be one, quoted otherwise. */
const tomlKey = (key: string): string => (/^[A-Za-z0-9_-]+$/u.test(key) ? key : tomlString(key));

/** The launch flags for a provider, or why there are none: a `{VARIABLE}` the login does not set plainly. */
export function codexProviderArgs(
  provider: CodexProvider,
  env: Readonly<Record<string, string>>,
): { readonly args: readonly string[] } | { readonly problem: string } {
  const select = ['-c', `model_provider=${tomlString(provider.id)}`];
  if (provider.baseUrl === undefined) return { args: select };
  const missing = templatePlaceholders(provider.baseUrl).filter(name => {
    const value = env[name];
    return value === undefined || !/^[A-Za-z0-9.-]+$/u.test(value);
  });
  if (missing.length > 0) {
    return {
      problem: `its Codex provider's base URL needs ${missing.join(', ')} set to a plain host name in the login's variables`,
    };
  }
  const baseUrl = provider.baseUrl.replace(PROVIDER_URL_PLACEHOLDER, (_, name: string) => env[name] as string);
  const table = `model_providers.${tomlKey(provider.id)}`;
  const set = (key: string, value: string): readonly string[] => ['-c', `${table}.${key}=${tomlString(value)}`];
  return {
    args: [
      ...set('name', provider.name ?? provider.id),
      ...set('base_url', baseUrl),
      ...(provider.keyVariable === undefined ? [] : set('env_key', provider.keyVariable)),
      ...set('wire_api', CODEX_WIRE_API),
      ...Object.entries(provider.queryParams ?? {})
        .toSorted(([left], [right]) => (left < right ? -1 : 1))
        .flatMap(([key, value]) => ['-c', `${table}.query_params.${tomlKey(key)}=${tomlString(value)}`]),
      ...select,
    ],
  };
}

/**
 * The flags that start a runtime on its provider's own model. Used only when nothing else chose a model: a model the ferret or
 * its profile names is passed by the launch already, and it must win.
 */
export function codexProviderModelArgs(model: string): readonly string[] {
  return ['-c', `model=${tomlString(model)}`];
}

/** What a login's template says Codex is started on: nothing, or the provider's flags, or why it cannot be put together. */
export type CodexLoginProvider =
  | {
      readonly kind: 'provider';
      readonly id: string;
      readonly args: readonly string[];
      readonly modelArgs: readonly string[];
      /** The names of the Codex half's variables that are the login's own key ({@link codexKeyVariables}): kept out of what Codex copies into files and shells. */
      readonly keyVariables: readonly string[];
    }
  /** A login with NO provider of its own that hands Codex its own key through the environment (an API key login): nothing to add to the argv but the names to keep out. */
  | { readonly kind: 'secrets'; readonly keyVariables: readonly string[] }
  | { readonly kind: 'problem'; readonly problem: string };

/** The variables Codex itself reads its own key from (a plain API-key login hands the key under one of these). */
const CODEX_OWN_KEY_VARIABLES: readonly string[] = ['OPENAI_API_KEY', 'CODEX_API_KEY'];

/**
 * The NAMES of the variables, in the Codex half's environment, that are THE LOGIN'S OWN KEY: the provider's `keyVariable` (Codex's
 * `env_key`), or, for a login with no provider of its own, the variable Codex reads its key from (`OPENAI_API_KEY`, `CODEX_API_KEY`) when
 * the template gives it as a `${secret:NAME}` reference. Names only (a template never holds a value). A login may carry OTHER secrets on
 * purpose for the commands a ferret runs (a `GITHUB_TOKEN`): those are not the key and stay as they are.
 */
export function codexKeyVariables(env: Readonly<Record<string, string>>, keyVariable?: string): readonly string[] {
  if (keyVariable !== undefined) return [keyVariable];
  return CODEX_OWN_KEY_VARIABLES.filter(name => env[name]?.includes('${secret:') === true);
}

/**
 * The provider Codex is started on for this login, read from the template Logins publishes (`LoginsApi.environmentTemplates`):
 * the login's Codex half when it is written with halves (`claude:` / `codex:`), else its own when its harness is Codex. `undefined`
 * for a login that has none and hands Codex no key of its own (a sign-in, a `withheld` template, a login of another tool): such a login
 * starts as it always did. A login with its own key but no provider answers `secrets`.
 */
export function codexLoginProvider(template: EnvironmentLoginTemplate | undefined): CodexLoginProvider | undefined {
  if (template === undefined || template.kind !== 'templates') return undefined;
  // Which half Codex is given, the way a runtime's wrapper picks it (`credentialHalves`): a login written with halves has its `codex:`
  // half (none if it has no such half); a login of one tool has one half, keyed by its own harness, so Codex has one only when that is Codex.
  const halves: Readonly<
    Record<
      string,
      { readonly env: Readonly<Record<string, string>>; readonly codexProvider?: CodexProvider } | undefined
    >
  > =
    template.claude !== undefined || template.codex !== undefined
      ? {
          codex:
            template.codex === undefined
              ? undefined
              : {
                  env: { ...(template.env ?? {}), ...template.codex.env },
                  codexProvider: template.codex.codexProvider,
                },
        }
      : { [template.harness]: { env: template.env ?? {}, codexProvider: template.codexProvider } };
  const half = halves.codex;
  const provider = half?.codexProvider;
  if (half === undefined) return undefined;
  if (provider === undefined) {
    const keyVariables = codexKeyVariables(half.env);
    return keyVariables.length === 0 ? undefined : { kind: 'secrets', keyVariables };
  }
  const built = codexProviderArgs(provider, half.env);
  if ('problem' in built) return { kind: 'problem', problem: built.problem };
  return {
    kind: 'provider',
    id: provider.id,
    args: built.args,
    modelArgs: provider.model === undefined ? [] : codexProviderModelArgs(provider.model),
    keyVariables: codexKeyVariables(half.env, provider.keyVariable),
  };
}
