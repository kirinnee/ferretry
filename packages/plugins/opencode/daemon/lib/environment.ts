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
 * Provider METADATA beside the key: the address and model selectors OpenCode (and the SDKs under it) read for a provider
 * (`OPENAI_BASE_URL`, `AZURE_RESOURCE_NAME`). The login owns them with its key: a launch strips them from the inherited environment
 * unless the login gives them, and no launch part, plugin variable or shell can set one for it.
 */
export const BUILT_IN_PROVIDER_METADATA_ENVIRONMENT = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'OPENAI_ORG_ID',
  'OPENAI_ORGANIZATION',
  'OPENAI_MODEL',
  'GEMINI_MODEL',
  'AZURE_RESOURCE_NAME',
  'AZURE_OPENAI_ENDPOINT',
  'AZURE_API_VERSION',
] as const;

/**
 * The SHAPE of provider metadata: a provider-prefixed name ending in an address, model or account selector. It is what a launch
 * reserves when no list names a variable (no catalog read, a provider the catalog does not know yet), so an unknown provider
 * variable is never passed through. Ferretry's own prefixes are never provider metadata.
 */
const METADATA_NAME =
  /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:BASE_URL|API_BASE|API_URL|ENDPOINT|(?:SMALL_FAST_|SMALL_)?MODEL|ORG_ID|ORGANIZATION|RESOURCE_NAME|API_VERSION|ACCOUNT_ID|GATEWAY_ID)$/u;
/**
 * Names that belong to Ferretry or to the tools a ferret runs (git, ssh, gh, tmux, the package managers, docker, kubectl), whatever a
 * list says: the catalog's own `env` lists GitHub account auth (`GITHUB_TOKEN`, `GH_TOKEN`) for a provider, and reserving or
 * stripping those would break git and `gh` for the ferret. Applied to EVERY source of owned names (built-in lists, the catalog's
 * names, the shape). The login's own value for one is never lost: a launch strips only what the login does not give, and the child
 * environment starts from the login's own variables.
 */
const NOT_PROVIDER = /^(?:FY_|FERRET|GIT_|SSH_|GITHUB_|GH_|TMUX|NPM_|NODE_|BUN_|DOCKER_|KUBE|CARGO_)/u;

/** Whether `name` is a tool's or Ferretry's own variable, which no provider list can claim. */
export const isProtectedName = (name: string): boolean => NOT_PROVIDER.test(name);

/** Whether `name` has the shape of a provider variable: a key (the `opencode:` half's own allowlist) or provider metadata. */
export const isProviderShaped = (name: string): boolean =>
  !isProtectedName(name) &&
  (isOpencodeProviderVariable(name) || (!isOpencodeSelector(name) && METADATA_NAME.test(name)));

/**
 * THE ownership policy, one for the pane and the ACP route: the login owns OpenCode's selectors and every provider variable (key and
 * metadata) of the providers it can name. `known` is the catalog's `env` names (models.dev, read at launch; empty when none was
 * read). The owned set is the selectors, the built-in lists, `known`, and — whatever the catalog says — every name SHAPED like a
 * provider variable, so an unreadable catalog only makes the policy more conservative, never looser. A protected name (Ferretry's
 * own or a tool's: `isProtectedName`) is in NONE of those sources, so no list can reserve or strip it.
 * - `owns(name)` is what Ferrets reserves (`Harness.loginOwnedEnv`): the child gets the login's value for it or none.
 * - `strip(provided)` is what a launch unsets from the inherited environment (`env -u`): every NAMED owned variable except the ones
 *   the login itself sets (`provided`, names only). A shaped name no list names cannot be unset by name; it is reserved instead.
 * Every stripped name is owned, so the two never disagree.
 */
export function providerOwnership(known: readonly string[] = []): {
  readonly owns: (name: string) => boolean;
  readonly strip: (provided?: readonly string[]) => readonly string[];
} {
  const named = new Set<string>(
    [...BUILT_IN_PROVIDER_ENVIRONMENT, ...BUILT_IN_PROVIDER_METADATA_ENVIRONMENT, ...known].filter(
      name => !isProtectedName(name),
    ),
  );
  const selectors = new Set<string>(UNSET);
  return {
    owns: name => isOpencodeSelector(name) || named.has(name) || isProviderShaped(name),
    strip: (provided = []) => {
      const keep = new Set(provided);
      return [...UNSET, ...[...named].filter(name => !keep.has(name) && !selectors.has(name))];
    },
  };
}

/** Every variable a launch unsets: OpenCode's selectors (never left alone) and every owned provider variable the login does not set itself. */
export const unsetNames = (provided: readonly string[] = [], known: readonly string[] = []): readonly string[] =>
  providerOwnership(known).strip(provided);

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
