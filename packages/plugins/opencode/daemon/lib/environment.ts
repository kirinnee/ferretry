import { isOpencodeProviderVariable, isOpencodeSelector } from '@ferretry/plugin-logins/contract';

/** Paths relative to one ferret's private home; the descriptor and every native process share these names. */
export const OPENCODE_HOME_ENV = {
  HOME: 'home',
  XDG_CONFIG_HOME: 'config',
  XDG_DATA_HOME: 'data',
  XDG_STATE_HOME: 'state',
  XDG_CACHE_HOME: 'cache',
  OPENCODE_DB: 'data/opencode.db',
  OPENCODE_CONFIG: 'opencode.json',
  TMPDIR: 'tmp',
};

/** Every OpenCode process gets the same private storage, including its otherwise shared /tmp/opencode. */
export function isolatedEnvironment(home: string): Readonly<Record<string, string>> {
  if (
    !/^\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+$/u.test(home) ||
    home.split('/').some(part => part === '.' || part === '..')
  )
    throw new Error('OpenCode needs a canonical absolute private home');
  return Object.fromEntries(Object.entries(OPENCODE_HOME_ENV).map(([name, relative]) => [name, `${home}/${relative}`]));
}

/**
 * What Ferrets reserves for the login (`Harness.loginOwnedEnv`): OpenCode's own selectors (the login gives none, so the child gets
 * none) and every provider key variable the `opencode:` half may set (one rule, `@ferretry/plugin-logins/contract`
 * `opencode-provider.ts`: a name shaped `…_API_KEY`, `…_AUTH_TOKEN` or `…_BEARER_TOKEN[_…]`). Every name on the built-in list below has
 * that shape, so what a launch strips from the inherited environment by that list is always reserved too: no launch part, plugin
 * variable or shell can add or outrank it. The catalog's own names (models.dev, read at launch) are stripped as well; a catalog
 * name that does not have the shape (an account id, a region) is stripped but not reserved, and an inherited key-shaped name on
 * NO list is reserved but cannot be stripped by name: the two declared residuals in docs/provider-presets.md.
 */
export const isLoginOwned = (name: string): boolean => isOpencodeSelector(name) || isOpencodeProviderVariable(name);

/** These inherited selectors must never attach to a shared server or carry an Anthropic subscription. */
const UNSET = [
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_CONTENT',
  'OPENCODE_CONFIG_DIR',
  'OPENCODE_SERVER',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'CLAUDECODE',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
] as const;

/**
 * The variables OpenCode reads a model provider's key from (models.dev's `env` lists), for the providers people most often hold a
 * key for. A launch strips every one the login does not give itself, so another provider's key inherited from the daemon never rides
 * into a ferret that was not given it. The catalog's own lists (`known`) widen this to every provider models.dev knows; this list is
 * what still holds when no catalog was read.
 */
export const BUILT_IN_PROVIDER_ENVIRONMENT = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'ZHIPU_API_KEY',
  'ZAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENROUTER_API_KEY',
  'MISTRAL_API_KEY',
  'GROQ_API_KEY',
  'XAI_API_KEY',
  'MOONSHOT_API_KEY',
  'MINIMAX_API_KEY',
  'DASHSCOPE_API_KEY',
  'ALIBABA_CODING_PLAN_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
  'CEREBRAS_API_KEY',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AZURE_API_KEY',
  'AZURE_OPENAI_API_KEY',
] as const;

/**
 * Every variable a launch unsets: OpenCode's selectors (never left alone, whatever a login names) and every provider variable — the
 * built-in list plus `known`, the catalog's — except the ones the login itself sets (`provided`, names only). With no catalog read
 * (`known` empty) the built-in list still holds: an unreadable catalog never leaves more inherited provider keys in, only the ones
 * no list names.
 */
export function unsetNames(provided: readonly string[] = [], known: readonly string[] = []): readonly string[] {
  const keep = new Set(provided);
  const selectors = new Set<string>(UNSET);
  const providers = [...new Set([...BUILT_IN_PROVIDER_ENVIRONMENT, ...known])].filter(
    name => !keep.has(name) && !selectors.has(name),
  );
  return [...UNSET, ...providers];
}

/**
 * The wrapper both routes share: the unset list, the private home, no self-update. Prefixing opaque Vault environments changes only
 * public selectors; no credential is opened here. `provided` is the NAMES the login's own environment sets (`ChildEnvironment.names`,
 * never a value) and `known` the catalog's provider variables: the pane and the ACP route get the SAME strip.
 */
function wrapper(home: string, provided: readonly string[], known: readonly string[]): readonly string[] {
  return [
    'env',
    ...unsetNames(provided, known).flatMap(name => ['-u', name]),
    ...Object.entries(isolatedEnvironment(home)).map(([name, value]) => `${name}=${value}`),
    // The pinned program must not replace itself with a newer release (measured: the 2.4.5 binary reads this name).
    'OPENCODE_DISABLE_AUTOUPDATE=1',
  ];
}

/** The pane's command. */
export function isolatedCommand(
  home: string,
  binary: string,
  args: readonly string[],
  provided: readonly string[] = [],
  known: readonly string[] = [],
): readonly string[] {
  return [...wrapper(home, provided, known), binary, ...args, '--standalone'];
}

/**
 * The ACP route's command: the same wrapper, then the program and `acp`, and nothing after it (the ACP runner starts only that exact
 * shape, so `--standalone` cannot follow; `opencode acp` runs its own server over stdio).
 */
export function isolatedAcpCommand(
  home: string,
  binary: string,
  provided: readonly string[] = [],
  known: readonly string[] = [],
): readonly string[] {
  return [...wrapper(home, provided, known), binary, 'acp'];
}

/** The variables the wrapper sets, which the ACP runner must be told it may (it accepts an assignment only of a name a harness registered). */
export const OPENCODE_SETTABLE_NAMES: readonly string[] = [
  ...Object.keys(OPENCODE_HOME_ENV),
  'OPENCODE_DISABLE_AUTOUPDATE',
];
