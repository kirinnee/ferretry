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
 * Inherited variables that would hand a launch somebody else's credential or another provider. `COPILOT_GITHUB_TOKEN` is
 * NOT here: it is the one the login's Vault reference puts in the child, and unsetting it would unsign every ferret.
 */
const UNSET = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_HOST',
  'GH_CONFIG_DIR',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'COPILOT_PROVIDER_BASE_URL',
  'COPILOT_PROVIDER_API_KEY',
  'COPILOT_PROVIDER_TYPE',
  'COPILOT_ALLOW_ALL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
] as const;

/** Prefixing opaque Vault environments changes only public selectors; no credential is opened here. */
export function isolatedCommand(home: string, binary: string, args: readonly string[]): readonly string[] {
  return [
    'env',
    ...UNSET.flatMap(name => ['-u', name]),
    ...Object.entries(isolatedEnvironment(home)).map(([name, value]) => `${name}=${value}`),
    binary,
    ...args,
  ];
}
