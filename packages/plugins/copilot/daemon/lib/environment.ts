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
 * The variables that choose the model provider Copilot talks to (bring-your-own-provider, docs/provider-presets.md § GitHub
 * Copilot on your own provider). A login made for it puts these in the child through the Vault; an inherited one is stripped,
 * so another provider's key or address never rides into a ferret that was not given it.
 */
const PROVIDER_ENVIRONMENT = [
  'COPILOT_PROVIDER_TYPE',
  'COPILOT_PROVIDER_BASE_URL',
  'COPILOT_PROVIDER_API_KEY',
  'COPILOT_MODEL',
] as const;

/**
 * Inherited variables that would hand a launch somebody else's credential or another provider. `COPILOT_GITHUB_TOKEN` is
 * NOT here: it is the one the login's Vault reference puts in the child, and unsetting it would unsign every ferret. The
 * provider variables (`PROVIDER_ENVIRONMENT`) are unset too, except the ones the login itself sets (`isolatedCommand`'s
 * `provided`). The next group is never given by a login: a `providers.json` path, a key command and extra headers or limits
 * are other routes to a provider, and `COPILOT_PROVIDERS_CONFIG` outranks the variables a login sets.
 */
const UNSET = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_HOST',
  'GH_CONFIG_DIR',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'COPILOT_PROVIDERS_CONFIG',
  'COPILOT_PROVIDER_API_KEY_COMMAND',
  'COPILOT_PROVIDER_HEADERS',
  'COPILOT_PROVIDER_MAX_PROMPT_TOKENS',
  'COPILOT_PROVIDER_MAX_OUTPUT_TOKENS',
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
 * login's own environment sets (`ChildEnvironment.names`, never a value): those provider variables are left alone and every
 * other one is unset.
 */
export function isolatedCommand(
  home: string,
  binary: string,
  args: readonly string[],
  provided: readonly string[] = [],
): readonly string[] {
  const unset = [...UNSET, ...PROVIDER_ENVIRONMENT.filter(name => !provided.includes(name))];
  return [
    'env',
    ...unset.flatMap(name => ['-u', name]),
    ...Object.entries(isolatedEnvironment(home)).map(([name, value]) => `${name}=${value}`),
    binary,
    ...args,
  ];
}
