import { COPILOT_HALF_NAMES } from '@ferretry/plugin-logins/contract';

/** Paths relative to one ferret's private home; the descriptor and every native process share these names. */
export const COPILOT_HOME_ENV = {
  COPILOT_HOME: '.',
  HOME: 'home',
  XDG_CONFIG_HOME: 'xdg-config',
  XDG_DATA_HOME: 'xdg-data',
  XDG_STATE_HOME: 'xdg-state',
  XDG_CACHE_HOME: 'xdg-cache',
  TMPDIR: 'tmp',
};

/** Every Copilot process gets the same private storage, so it never reads or writes the person's own `~/.copilot`. */
export function isolatedEnvironment(home: string): Readonly<Record<string, string>> {
  if (
    !/^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u.test(home) ||
    home.split('/').some(part => part === '.' || part === '..')
  )
    throw new Error('Copilot needs a canonical absolute private home');
  return Object.fromEntries(
    Object.entries(COPILOT_HOME_ENV).map(([name, relative]) => [name, relative === '.' ? home : `${home}/${relative}`]),
  );
}

/**
 * Every variable Copilot 1.0.121 reads to choose, reach or authenticate a model provider (bring-your-own-provider,
 * docs/provider-presets.md § GitHub Copilot on your own provider), taken from the pinned release's own bundle. Only the four a
 * login's `copilot:` half may set (`COPILOT_HALF_NAMES`) can ever reach a launch, and only as the LOGIN gave them; every other one
 * is unset in the child, so a bearer token, a headers value, a `providers.json` path or a key command from any other source
 * (the host, a shell, a launch part) cannot outrank or replace the login's key.
 */
const PROVIDER_ENVIRONMENT = [
  'COPILOT_PROVIDER_TYPE',
  'COPILOT_PROVIDER_BASE_URL',
  'COPILOT_PROVIDER_API_KEY',
  'COPILOT_PROVIDER_BEARER_TOKEN',
  'COPILOT_PROVIDER_API_KEY_COMMAND',
  'COPILOT_PROVIDER_HEADERS',
  'COPILOT_PROVIDER_WIRE_API',
  'COPILOT_PROVIDER_WIRE_MODEL',
  'COPILOT_PROVIDER_MODEL_ID',
  'COPILOT_PROVIDER_AZURE_API_VERSION',
  'COPILOT_PROVIDER_GHES_HOST',
  'COPILOT_PROVIDER_GHES_TOKEN',
  'COPILOT_PROVIDER_MAX_PROMPT_TOKENS',
  'COPILOT_PROVIDER_MAX_OUTPUT_TOKENS',
  'COPILOT_PROVIDER_TRANSPORT',
  'COPILOT_PROVIDER_VISION',
  'COPILOT_PROVIDERS_CONFIG',
  'COPILOT_ENABLE_ALT_PROVIDERS',
  'COPILOT_MODEL',
] as const;

/**
 * GitHub's documented child-env filter, the same word on the pane and the ACP route: shell tools and MCP servers must inherit
 * neither the login's GitHub token nor a provider key. Listing a name the login does not set changes nothing.
 */
export const COPILOT_SECRET_ENV_FLAG = '--secret-env-vars=COPILOT_GITHUB_TOKEN,COPILOT_PROVIDER_API_KEY';

/**
 * Whether Copilot would read `name` to choose a provider: a listed one, or any `COPILOT_PROVIDER…` name a later release adds.
 * It is what Ferrets reserves for the login (`Harness.loginOwnedEnv`): no launch part, plugin or shell may set one.
 */
export const isProviderVariable = (name: string): boolean =>
  name.startsWith('COPILOT_PROVIDER') || (PROVIDER_ENVIRONMENT as readonly string[]).includes(name);

/**
 * Inherited variables that would hand a launch somebody else's credential. `COPILOT_GITHUB_TOKEN` is NOT here: it is the one the
 * login's Vault reference puts in the child, and unsetting it would unsign every ferret. The provider variables
 * (`PROVIDER_ENVIRONMENT`) are unset too, except the four the login itself sets (`isolatedCommand`'s `provided`).
 */
const UNSET = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_HOST',
  'GH_CONFIG_DIR',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'COPILOT_ALLOW_ALL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
] as const;

/**
 * Prefixing opaque Vault environments changes only public selectors; no credential is opened here. `provided` is the NAMES the
 * login's own environment sets (`ChildEnvironment.names`, never a value): of those, only the four a `copilot:` half may set are
 * left alone; every other provider variable is unset, whatever `provided` claims.
 */
export function isolatedCommand(
  home: string,
  binary: string,
  args: readonly string[],
  provided: readonly string[] = [],
): readonly string[] {
  const unset = [
    ...UNSET,
    ...PROVIDER_ENVIRONMENT.filter(name => !(COPILOT_HALF_NAMES.includes(name) && provided.includes(name))),
  ];
  return [
    'env',
    ...unset.flatMap(name => ['-u', name]),
    ...Object.entries(isolatedEnvironment(home)).map(([name, value]) => `${name}=${value}`),
    binary,
    ...args,
  ];
}
