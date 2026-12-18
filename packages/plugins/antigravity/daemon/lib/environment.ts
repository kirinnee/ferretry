/**
 * What moves with ONE ferret's private home. agy keeps its settings, skills, MCP profile and conversations under
 * `$HOME/.gemini` (docs: antigravity.google/docs/cli/using, gcli-migration) and documents NO variable or flag that moves
 * them, so `HOME` is the only handle there is. Its sign-in is not here: on a host with a keyring (macOS) the tokens
 * sit in the OS keyring, which is the logged-in user's, not HOME's; where there is none, agy keeps a token FILE under HOME
 * (`ANTIGRAVITY_TOKEN_FILE`), which a ferret's private HOME does not hold until the host login is linked in (README). Paths are relative to the ferret's home; the descriptor and every native process share them.
 */
export const ANTIGRAVITY_HOME_ENV = { HOME: 'home', TMPDIR: 'tmp' };

/** Every agy process of a ferret gets the same private HOME and temp folder. */
export function isolatedEnvironment(home: string): Readonly<Record<string, string>> {
  if (
    !/^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u.test(home) ||
    home.split('/').some(part => part === '.' || part === '..')
  )
    throw new Error('Antigravity needs a canonical absolute private home');
  return Object.fromEntries(
    Object.entries(ANTIGRAVITY_HOME_ENV).map(([name, relative]) => [name, `${home}/${relative}`]),
  );
}

/**
 * Inherited names that must not steer a ferret's agy: another harness's homes, and the API-key route (a key in the
 * environment is a second way to sign in, so this harness never uses it: its sign-in is the owner's own, on the machine).
 * `DBUS_SESSION_BUS_ADDRESS` is deliberately NOT here: it is how agy reaches the owner's keyring.
 */
const UNSET = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
] as const;

/** `AGY_CLI_DISABLE_AUTO_UPDATE` is the documented switch: a ferret's pane must not replace the binary under its siblings. */
export function isolatedCommand(home: string, binary: string, args: readonly string[]): readonly string[] {
  return [
    'env',
    ...UNSET.flatMap(name => ['-u', name]),
    ...Object.entries(isolatedEnvironment(home)).map(([name, value]) => `${name}=${value}`),
    'AGY_CLI_DISABLE_AUTO_UPDATE=true',
    binary,
    ...args,
  ];
}

/** The variables the ACP runner may be told to set on a launch (it accepts an assignment only of a name a harness registered). */
export const ANTIGRAVITY_SETTABLE_NAMES: readonly string[] = [
  ...Object.keys(ANTIGRAVITY_HOME_ENV),
  'AGY_CLI_DISABLE_AUTO_UPDATE',
];
