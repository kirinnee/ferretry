/**
 * Paths relative to one ferret's private home; the descriptor and every native process share these names. `KIRO_HOME` is
 * the home itself (steering, settings, skills and agents live under it) and `XDG_DATA_HOME` / `XDG_RUNTIME_DIR` carry the
 * rest: measured, `KIRO_HOME` plus `XDG_DATA_HOME` leave nothing under the real HOME (`data.sqlite3`, logs, receipts).
 */
export const KIRO_HOME_ENV = {
  KIRO_HOME: '.',
  HOME: 'home',
  XDG_CONFIG_HOME: 'xdg-config',
  XDG_DATA_HOME: 'xdg-data',
  XDG_STATE_HOME: 'xdg-state',
  XDG_CACHE_HOME: 'xdg-cache',
  XDG_RUNTIME_DIR: 'xdg-runtime',
  TMPDIR: 'tmp',
};

/** Plain switches every Kiro process of a ferret gets: no telemetry, and no self-update under its siblings. */
const FIXED = { KIRO_DISABLE_TELEMETRY: '1', KIRO_NO_AUTO_UPDATE: '1' } as const;

/** The variables the ACP runner may be told to set on a launch (it accepts an assignment only of a name a harness registered). */
export const KIRO_SETTABLE_NAMES: readonly string[] = [...Object.keys(KIRO_HOME_ENV), ...Object.keys(FIXED)];

/** Every Kiro process gets the same private storage, so it never reads or writes the person's own `~/.kiro`. */
export function isolatedEnvironment(home: string): Readonly<Record<string, string>> {
  if (
    !/^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u.test(home) ||
    home.split('/').some(part => part === '.' || part === '..')
  )
    throw new Error('Kiro needs a canonical absolute private home');
  return Object.fromEntries(
    Object.entries(KIRO_HOME_ENV).map(([name, relative]) => [name, relative === '.' ? home : `${home}/${relative}`]),
  );
}

/**
 * Inherited variables that would move a ferret's Kiro onto somebody else's data or another harness's credential.
 * `KIRO_API_KEY` is NOT here: it is the one variable a Kiro API-key login's Vault reference puts in the child, and unsetting it
 * would unsign every ferret. The `KIRO_*` names are the ones the binary reads (measured, strings): each would otherwise
 * point the ferret at the host's own data, settings, daemon or log file.
 */
const UNSET = [
  'KIRO_DATA_DIR',
  'KIRO_DEFAULT_SETTINGS',
  'KIRO_DAEMON_DIR',
  'KIRO_DAEMON_IDLE_SECS',
  'KIRO_CHAT_LOG_FILE',
  'KIRO_SESSION_ID',
  'KIRO_TUI_READY_FILE',
  'KIRO_TUI_READY_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
] as const;

/** Prefixing opaque Vault environments changes only public selectors; no credential is opened here. */
export function isolatedCommand(home: string, binary: string, args: readonly string[]): readonly string[] {
  return [
    'env',
    ...UNSET.flatMap(name => ['-u', name]),
    ...Object.entries({ ...isolatedEnvironment(home), ...FIXED }).map(([name, value]) => `${name}=${value}`),
    binary,
    ...args,
  ];
}
