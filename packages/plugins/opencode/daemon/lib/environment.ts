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
 * none) and every provider key variable (the login's value, or none) — the SAME names an `opencode:` half may set, one rule
 * (`@ferretry/plugin-logins/contract` `opencode-provider.ts`). No launch part, plugin variable or shell can add or outrank one.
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
 * into a ferret that was not given it. The catalog's own lists (`isolatedCommand`'s `known`) widen this to every provider models.dev
 * knows; this list is what still holds when no catalog was read.
 */
const PROVIDER_ENVIRONMENT = [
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
 * Prefixing opaque Vault environments changes only public selectors; no credential is opened here. `provided` is the NAMES the
 * login's own environment sets (`ChildEnvironment.names`, never a value): those provider variables are left alone and every other
 * one — the built-in list and `known`, the catalog's — is unset. OpenCode's own selectors are never left alone, whatever a login names.
 */
export function isolatedCommand(
  home: string,
  binary: string,
  args: readonly string[],
  provided: readonly string[] = [],
  known: readonly string[] = [],
): readonly string[] {
  const keep = new Set(provided);
  const selectors = new Set<string>(UNSET);
  const providers = [...new Set([...PROVIDER_ENVIRONMENT, ...known])].filter(
    name => !keep.has(name) && !selectors.has(name),
  );
  return [
    'env',
    ...[...UNSET, ...providers].flatMap(name => ['-u', name]),
    ...Object.entries(isolatedEnvironment(home)).map(([name, value]) => `${name}=${value}`),
    // The pinned program must not replace itself with a newer release (measured: the 2.4.5 binary reads this name).
    'OPENCODE_DISABLE_AUTOUPDATE=1',
    binary,
    ...args,
    '--standalone',
  ];
}
