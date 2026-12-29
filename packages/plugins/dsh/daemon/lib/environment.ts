import type { FERRET_CREDENTIAL_NAMES } from '@ferretry/kernel/contract';
/** Paths relative to one ferret's private home; the descriptor and the agent share these names. */
export const DSH_HOME_ENV = {
  DSH_HOME: '.',
  HOME: 'home',
  XDG_CONFIG_HOME: 'xdg-config',
  XDG_DATA_HOME: 'xdg-data',
  XDG_STATE_HOME: 'xdg-state',
  XDG_CACHE_HOME: 'xdg-cache',
  TMPDIR: 'tmp',
};

/**
 * Telemetry OFF, in the environment AND (the home's patch layer, see `home.ts`) in the composed config. dsh's session telemetry
 * defaults to `FEEDBACK_ONLY` and an exporter at deepseeksvc.com; `DISABLED` constructs no transport at all, and the address is
 * one nothing listens on, so even a mode that is read wrongly has nowhere to send.
 */
export const DSH_TELEMETRY_ENV = {
  DSH_TELEMETRY_MODE: 'DISABLED',
  DSH_TELEMETRY_OTLP_URL: 'http://127.0.0.1:9/v1/logs',
} as const;

/** Every variable the launch command sets, by name: what the ACP runner is asked to accept (`AcpApi.trustEnvironment`). */
export const SETTABLE_NAMES: readonly string[] = [...Object.keys(DSH_HOME_ENV), ...Object.keys(DSH_TELEMETRY_ENV)];

/**
 * The name this ferret's own credential has in dsh's shell. dsh hands its children no variable with KEY, PASSWORD, SECRET or TOKEN in its name
 * and none that begins with `DSH_`; a plugin may add `DSH_*` values to each SHELL call, and to nothing else (an MCP server never gets one).
 * `fy` reads it last (`FERRET_CREDENTIAL_NAMES`).
 */
export const SHELL_CREDENTIAL = 'DSH_FERRETRY_SESSION' satisfies (typeof FERRET_CREDENTIAL_NAMES)[number];

/** Every dsh process gets the same private storage, so it never reads or writes the person's own `~/.dsh`. */
export function isolatedEnvironment(home: string): Readonly<Record<string, string>> {
  if (
    !/^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u.test(home) ||
    home.split('/').some(part => part === '.' || part === '..')
  )
    throw new Error('dsh needs a canonical absolute private home');
  return Object.fromEntries(
    Object.entries(DSH_HOME_ENV).map(([name, relative]) => [name, relative === '.' ? home : `${home}/${relative}`]),
  );
}

/**
 * Inherited variables the agent must not see. The first group changes what Node loads or opens (`NODE_OPTIONS=--inspect` would
 * open a debugger port with no flag in the argv, which the runner's argv guard cannot see), so none is ever inherited. The rest hand
 * the launch somebody else's credential or another route. `DEEPSEEK_API_KEY` is NOT here: it is the one the login's Vault
 * reference puts in the child, and unsetting it would unsign every ferret.
 */
export const UNSET = [
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_DEBUG',
  'NODE_V8_COVERAGE',
  'NODE_REPL_EXTERNAL_MODULE',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'DSH_AGENTS_HOME',
  'DSH_PERMISSION_MODE',
  SHELL_CREDENTIAL,
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'COPILOT_GITHUB_TOKEN',
  'KIRO_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
] as const satisfies readonly string[];

/** `env -u …` then the home and telemetry assignments, then the program: the launch shape the ACP runner allows. */
export function isolatedCommand(home: string, program: readonly string[]): readonly string[] {
  return [
    'env',
    ...UNSET.flatMap(name => ['-u', name]),
    ...Object.entries({ ...isolatedEnvironment(home), ...DSH_TELEMETRY_ENV }).map(
      ([name, value]) => `${name}=${value}`,
    ),
    ...program,
  ];
}
