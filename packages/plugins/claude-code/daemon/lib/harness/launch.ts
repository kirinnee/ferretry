import { compactionExtrasOf, type LaunchPart } from '@ferretry/core-ferrets/contract';
import {
  CHANNEL_AGENT_INSTRUCTION,
  CLAUDE_CHANNELS_FLAG,
  toolsServer,
  claudeChannelsFor,
  FERRETRY_MCP_SERVER,
} from '@ferretry/plugin-runtimes/contract';
import { type HarnessConfig, type HooksItem, launchFlagsKept, type SettingsItem } from '../../../contract/index.ts';
import { CLAUDE_CODE_FACTS } from './facts.ts';
import { API_KEY_SEED_NAME, API_KEY_SEED_SCRIPT, API_KEY_SEED_SHELL, seededCommand } from './api-key-seed.ts';
import {
  CLAUDE_HOME_ENV,
  CLAUDE_PROMPT_ENV,
  CLAUDE_RM_WAIVER_ENV,
  CLAUDE_UNSET_ENV,
  fixedLayer,
  rmWaiverApplies,
} from './fixed-layer.ts';
import { deepMergeSettings, pinnedOverlay } from './settings.ts';
import { launchReasoningEffort, reasoningLevel } from './launch-effort.ts';
import { sandboxInstruction, sandboxSettings } from './own-sandbox.ts';
import { startupEffortArguments, startupModelArguments } from './startup.ts';
import { ownStatusLine, USAGE_STAMP_FILE, usageStatusLine } from './statusline.ts';
import { withLightStart } from './light-start.ts';
import { CLAUDE_KEPT_CHATS } from './kept-chats.ts';
import { SEND_NOW_KEYBINDINGS } from './send-now.ts';

/**
 * WHAT A CLAUDE CODE HOME HOLDS AND HOW CLAUDE IS STARTED IN IT.
 *
 * A ferret's home is its `CLAUDE_CONFIG_DIR`: Claude Code reads `CLAUDE.md` there as its user-level memory (how
 * it takes instructions), `settings.json` for the settings and hooks items, the fixed `--settings` overlay and
 * the file `--mcp-config` names (MCP). Pure: the adapter writes the text through the ferret's `agent-homes` root.
 */

export const HOME_FILES = {
  memory: CLAUDE_CODE_FACTS.instructionFile,
  settings: 'settings.json',
  overlay: 'launch-settings.json',
  claudeJson: '.claude.json',
  conversation: 'conversation.json',
  mcp: CLAUDE_CODE_FACTS.mcp.file,
  keybindings: 'keybindings.json',
} as const;

export interface HomeInputs {
  readonly folder: string;
  /**
   * The launch hands Claude a 1-year token through a pipe ({@link CLAUDE_TOKEN_HANDOFF_ENV}). The `--settings` overlay then
   * sets `CLAUDE_CODE_OAUTH_TOKEN` empty, so a repo's `.claude/settings*.json` `env` cannot put another account in its place
   * (Claude reads that variable BEFORE the descriptor); the rest of the pins are {@link TOKEN_LAUNCH_SETTINGS_ENV}. `--settings` beating project AND local settings is measured (`token-settings-probe.test.ts`).
   */
  readonly tokenLogin?: boolean | undefined;
  /** The address the login names itself: what a token launch pins in place of the maker's. */
  readonly loginAddress?: string | undefined;
  readonly permissionMode: HarnessConfig['permissionMode'];
  /** Instructions already filtered by `when` and ordered by Ferrets. */
  readonly instructions: readonly { readonly id: string; readonly text: string }[];
  readonly parts: readonly LaunchPart[];
  /** The settings items on this machine, by name (`config/claude-code/settings/<name>.yaml`). */
  readonly settings: ReadonlyMap<string, SettingsItem>;
  readonly hooks: ReadonlyMap<string, HooksItem>;
  readonly effort?: string | undefined;
  /** The start asked for (`true`) or against (`false`) the harness's fast mode; absent leaves Claude's own setting. */
  readonly fast?: boolean | undefined;
  /**
   * The ferret is launched with Ferretry's message channel (see {@link channelsOn}): the tools server (always in its MCP
   * servers) carries the channel marker (run as {@link HomeInputs.fyCommand}, with the launch marker) and its memory says how to treat channel messages.
   */
  readonly channels?: boolean | undefined;
  /** The `fy` executable the tools server runs as (every launch gets the server). */
  readonly fyCommand?: string | undefined;
  /**
   * The login the daemon is starting this ferret on, and the ferret's home. With both, the launch overlay carries the status
   * line that hands the subscription's usage number in (see `statusline.ts`); with either missing there is none.
   */
  readonly login?: string | undefined;
  readonly home?: string | undefined;
  /** The installed Claude's version, when known. */
  readonly version?: string | undefined;
}

/**
 * Whether a launch gets the channel: the `channels` setting when it is written, otherwise only a login whose own account file
 * says `claude_max` (the `account` part Runtimes adds). Team, Enterprise, any other type and an unknown one are OFF: a refused
 * channel would only cost every message a receipt window before it was typed.
 */
export const channelsOn = (explicit: boolean | undefined, parts: readonly LaunchPart[]): boolean =>
  claudeChannelsFor(explicit, parts.flatMap(part => (part.kind === 'account' ? [part.organizationType] : [])).at(-1));

export interface HomeText {
  readonly memory: string;
  readonly settings: string;
  readonly overlay: string;
  readonly claudeJson: string;
  /** The MCP file: always written, because it always holds Ferretry's own tools server. */
  readonly mcp: string;
  /** The key bindings the launch pins (the send-now chord), whole. */
  readonly keybindings: string;
}

const byName = <T>(items: ReadonlyMap<string, T>): readonly T[] =>
  [...items.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, item]) => item);

/** Every rule any item denies, once each and in name order; `undefined` when no item denies anything. */
function deniedByAny(items: readonly SettingsItem[]): readonly unknown[] | undefined {
  const lists = items.flatMap(({ settings }) => {
    const permissions = settings.permissions as { readonly deny?: unknown } | null | undefined;
    return Array.isArray(permissions?.deny) ? [permissions.deny as readonly unknown[]] : [];
  });
  return lists.length === 0 ? undefined : [...new Set(lists.flat())];
}

/**
 * The settings document: each item's settings in name order, each hooks item's hooks appended per event. `permissions.deny` ADDS UP
 * over the items, as Claude adds it up over its own files: every other list is replaced by the later item, and a guard of one item
 * must not go because another item denies something too (an agent's edit that only denies more waits for nobody).
 */
export function settingsDocument(inputs: Pick<HomeInputs, 'settings' | 'hooks' | 'effort'>): Record<string, unknown> {
  let document: Record<string, unknown> = {};
  for (const item of byName(inputs.settings)) document = deepMergeSettings(document, item.settings);
  const deny = deniedByAny(byName(inputs.settings));
  if (deny !== undefined) document = deepMergeSettings(document, { permissions: { deny } });
  const hooks: Record<string, unknown[]> = {};
  const declared = document.hooks;
  if (typeof declared === 'object' && declared !== null && !Array.isArray(declared))
    for (const [event, list] of Object.entries(declared)) if (Array.isArray(list)) hooks[event] = [...list];
  for (const item of byName(inputs.hooks))
    for (const [event, list] of Object.entries(item.hooks)) hooks[event] = [...(hooks[event] ?? []), ...list];
  if (Object.keys(hooks).length > 0) document.hooks = hooks;
  // The start request's level is the one the home persists, where `/effort` would write it. Claude reads none from here: what it
  // runs on is the launch's `--effort` ({@link launchEffort}).
  if (inputs.effort !== undefined) document.effortLevel = inputs.effort;
  return document;
}

/**
 * What a token launch's `--settings` overlay pins in `env` so no repo or agent-written `.claude/settings*.json` can swap the
 * account or send the 1-year token elsewhere (security review 1, H2; MEASURED on Claude Code 2.1.327). Claude checks
 * `ANTHROPIC_AUTH_TOKEN` BEFORE `CLAUDE_CODE_OAUTH_TOKEN` and the fd, and this build sends the OAuth token to whatever
 * `ANTHROPIC_BASE_URL` says; `--settings` beats project AND local settings (measured), so pinning every variable that
 * outranks or redirects the fd token closes it. The base URL is a VALUE, not '' (no empty-string edge).
 *
 * Security review 2 (MEASURED on 2.1.327, real Claude, fake token, local listeners):
 * - H1: a repo's `NODE_TLS_REJECT_UNAUTHORIZED=0` or `NODE_EXTRA_CA_CERTS` plus `HTTPS_PROXY` let the proxy read the bearer token in
 *   plain text; pinning verification ON and no extra CA made both leak nothing (Claude refused the certificate). The proxy
 *   variables themselves stay: with TLS verified a proxy only sees `CONNECT host:443`. TRADE-OFF: a token login cannot run
 *   behind a TLS-inspecting proxy; that is the point.
 * - H2: `CLAUDE_CODE_USE_ANTHROPIC_AWS` / `_ANTHROPIC_GOOGLE_CLOUD` / `_MANTLE` (and `_GATEWAY`) swapped the account and sent the
 *   whole request to the repo's server, and a top-level `apiKeyHelper` (see {@link TOKEN_LAUNCH_SETTINGS_KEYS}) replaced the
 *   token with the repo's key. `CLAUDE_CODE_REMOTE` is pinned as cheap hardening.
 * - Review 3, MED 1: a repo's `ANTHROPIC_CUSTOM_HEADERS` with an `Authorization: Bearer X` line replaced the fd token on every request (account swap);
 *   pinning it empty sent only the fd token (MEASURED on 2.1.327). TRADE-OFF: a token launch drops custom headers the owner's profile set.
 * DECLARED FOLLOW-UP: this is a pin list and will keep chasing new Claude versions; the durable fix is to REFUSE a token launch
 * whose repo settings set an `env` key matching `ANTHROPIC_*|CLAUDE_CODE_USE_*|NODE_TLS_*|NODE_EXTRA_CA_CERTS|*_PROXY` or an `apiKeyHelper`.
 */
export const TOKEN_LAUNCH_SETTINGS_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_OAUTH_TOKEN: '',
  ANTHROPIC_AUTH_TOKEN: '',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_UNIX_SOCKET: '',
  ANTHROPIC_CUSTOM_HEADERS: '',
  ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
  CLAUDE_CODE_USE_BEDROCK: '',
  CLAUDE_CODE_USE_VERTEX: '',
  CLAUDE_CODE_USE_FOUNDRY: '',
  CLAUDE_CODE_USE_ANTHROPIC_AWS: '',
  CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '',
  CLAUDE_CODE_USE_MANTLE: '',
  CLAUDE_CODE_USE_GATEWAY: '',
  CLAUDE_CODE_REMOTE: '',
  NODE_TLS_REJECT_UNAUTHORIZED: '1',
  NODE_EXTRA_CA_CERTS: '',
};

/** {@link TOKEN_LAUNCH_SETTINGS_ENV} for a login that names its address, or goes to its maker. */
const tokenPins = (address: string | undefined): Readonly<Record<string, string>> =>
  address === undefined ? TOKEN_LAUNCH_SETTINGS_ENV : { ...TOKEN_LAUNCH_SETTINGS_ENV, ANTHROPIC_BASE_URL: address };

/** The top-level keys a token launch's overlay pins besides `env`: a repo's `apiKeyHelper` would replace the token with its own key. */
export const TOKEN_LAUNCH_SETTINGS_KEYS: Readonly<Record<string, string>> = { apiKeyHelper: '' };

/** Whether a settings document's own `env` turns a cloud on (`CLAUDE_CODE_USE_BEDROCK` and its kind); empty or off does not. */
const onACloud = (document: Readonly<Record<string, unknown>>): boolean =>
  Object.entries((document.env ?? {}) as Record<string, unknown>).some(
    ([name, value]) => name.startsWith('CLAUDE_CODE_USE_') && !/^(?:|0|false|no|off)$/iu.test(String(value)),
  );

/** The text of every file a launch writes into the home. */
export function homeText(inputs: HomeInputs): HomeText {
  // The compaction hooks carry what a plugin added to them for THIS launch (Board's task lines, while Board is on).
  const fixed = fixedLayer(inputs.permissionMode, inputs.folder, compactionExtrasOf(inputs.parts));
  const own = settingsDocument(inputs);
  // The repository's approved settings ride in the overlay (below): a pinned launch reads the project's settings from nowhere else.
  const pin = projectPinOf(inputs.parts);
  const memory = [
    ...inputs.instructions.map(entry => entry.text.trim()),
    // Ferretry's own channel words come BEFORE the parts, so the person's profile rules (the last part) stay the last words.
    ...(inputs.channels === true ? [CHANNEL_AGENT_INSTRUCTION] : []),
    ...sandboxInstruction(inputs.parts, [own, ...(pin?.documents ?? [])]),
    ...inputs.parts.flatMap(part => (part.kind === 'instruction' ? [part.text.trim()] : [])),
  ]
    .filter(text => text !== '')
    .join('\n\n');
  const servers = {
    ...Object.fromEntries(inputs.parts.flatMap(part => (part.kind === 'mcp' ? [[part.name, part.config]] : []))),
    // Ours is added LAST, on every launch: a profile's own server of that name never replaces it (it is also the server the
    // channel is loaded from, with its marker only when the channel is on).
    [FERRETRY_MCP_SERVER]: toolsServer(inputs.fyCommand ?? 'fy', inputs.channels === true) as never,
  };
  // The runtime's default model (a `model` part) stands where the person's own `model` would: the runtime was published with
  // that one already weighed (`runtimeModels`), and here a project's settings and a resumed conversation still win over it. Where
  // the settings themselves send Claude to a cloud it is left out: a cloud's model names are the person's own.
  // (A token launch turns every cloud off in its overlay below, so there the settings' switch says nothing.)
  const model =
    inputs.tokenLogin !== true && onACloud(own)
      ? undefined
      : inputs.parts.flatMap(part => (part.kind === 'model' ? [part.model] : [])).at(-1);
  const light = withLightStart({ ...CLAUDE_KEPT_CHATS, ...own }, pin?.documents);
  const settings = deepMergeSettings({ ...light, ...(model === undefined ? {} : { model }) }, fixed.settings);
  // The compaction trigger a login publishes (a `compact` part), where Claude reads it: `autoCompactWindow`.
  const compactAt = inputs.parts.flatMap(part => (part.kind === 'compact' ? [part.at] : [])).at(-1);
  const ownOverlay = {
    ...fixed.overlay,
    ...(inputs.tokenLogin === true ? { ...TOKEN_LAUNCH_SETTINGS_KEYS, env: tokenPins(inputs.loginAddress) } : {}),
    ...(inputs.fast === undefined ? {} : { fastMode: inputs.fast }),
    ...(compactAt === undefined ? {} : { autoCompactWindow: compactAt }),
    ...sandboxSettings(inputs.parts, inputs.version),
  };
  // The person's own status line (their settings, else the approved project's last one) is chained, never replaced.
  const ownLine = (pin?.documents ?? []).reduce<ReturnType<typeof ownStatusLine>>(
    (found, document) => ownStatusLine(document) ?? found,
    ownStatusLine(own),
  );
  const withUsage =
    inputs.login === undefined || inputs.login === '' || inputs.home === undefined || inputs.home === ''
      ? ownOverlay
      : {
          ...ownOverlay,
          statusLine: usageStatusLine({
            fyCommand: inputs.fyCommand ?? 'fy',
            login: inputs.login,
            stamp: `${inputs.home}/${USAGE_STAMP_FILE}`,
            own: ownLine?.command,
            extra: ownLine?.extra,
          }),
        };
  // They ride in THIS file (Claude takes one `--settings`; measured), under the launch's own keys.
  const overlay = pin === undefined ? withUsage : pinnedOverlay(pin.documents, withUsage);
  return {
    memory: memory === '' ? '' : `${memory}\n`,
    settings: `${JSON.stringify(settings, null, 2)}\n`,
    overlay: `${JSON.stringify(overlay, null, 2)}\n`,
    claudeJson: `${JSON.stringify(fixed.claudeJson, null, 2)}\n`,
    mcp: `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`,
    keybindings: SEND_NOW_KEYBINDINGS,
  };
}

/**
 * The launch flags the selected settings items carry, item by item in name order (the order their settings merge in, so
 * the later item's flag comes later on the command line). Every word is its own argv word, whatever it holds.
 */
export const settingsFlags = (settings: ReadonlyMap<string, SettingsItem>): readonly string[] =>
  byName(settings).flatMap(item => item.flags ?? []);

/** What a launch pinned to the approved project settings carries: the documents and the folders whose memory files are read. */
export interface ProjectPin {
  readonly documents: readonly unknown[];
  readonly directories: readonly string[];
  /** The repository is TRUSTED: its own skills, agents and commands are brought back as a plugin folder of the home ({@link REPO_CONTENT_FOLDER}). */
  readonly content: boolean;
}

/**
 * The folder of a ferret's home that holds a TRUSTED repository's own `.claude/skills`, `agents` and `commands`, copied there at
 * every launch and handed to Claude as a plugin (`--plugin-dir`). A folder that is not there is a repository that loads none of them.
 * MEASURED (Claude Code 2.1.327, `tests/integration/project-pin-real.test.ts`): with the pin, Claude loads none of the three; as a
 * plugin folder all three reach the model (named `repo:<name>`) and no live project hook runs.
 */
export const REPO_CONTENT_FOLDER = 'repo-content';
/** The plugin's one file: its name is what the skills, agents and commands are prefixed with. */
export const REPO_CONTENT_MANIFEST = '.claude-plugin/plugin.json';
export const REPO_CONTENT_PLUGIN = 'repo';
/** The three folders of a repository's `.claude` a trusted repository brings, relative to its work folder and to the plugin. */
export const REPO_CONTENT_KINDS = ['skills', 'agents', 'commands'] as const;

/** The pin the launch's `project-settings` part asks for (the last one wins), or `undefined` for a launch that has none. */
export function projectPinOf(parts: readonly LaunchPart[]): ProjectPin | undefined {
  const part = parts.flatMap(each => (each.kind === 'project-settings' ? [each] : [])).at(-1);
  return part === undefined
    ? undefined
    : { documents: part.documents, directories: part.directories, content: part.content === true };
}

/**
 * The flags and variable of a PINNED launch (MEASURED on Claude Code 2.1.327, `tests/integration/project-pin-real.test.ts`):
 * `--setting-sources user` makes Claude read no `.claude/settings.json` or `settings.local.json` of the project (nor of the
 * git root or the main checkout), at start AND when a file changes while it runs; the approved settings come in through the
 * overlay instead. That flag also stops the project's `CLAUDE.md` and `.claude/rules` from loading, so the work folder
 * is added with `--add-dir` and `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, which loads exactly those two (measured: both
 * appeared in the request, and no project hook ran). That flag also stops the project's own `.claude/skills`, `agents` and
 * `commands`, so those come back ONLY for a trusted repository, as a plugin folder (`--plugin-dir`, {@link REPO_CONTENT_FOLDER}).
 * `=` spells each value so a variadic flag swallows nothing after it.
 */
export const PIN_MEMORY_ENV = { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' } as const;
const pinFlags = (pin: ProjectPin | undefined, home: string): readonly string[] =>
  pin === undefined
    ? []
    : [
        '--setting-sources=user',
        // A trusted repository's skills, agents and commands (the pin switches off the project's own): a plugin folder the home holds.
        ...(pin.content ? [`--plugin-dir=${home}/${REPO_CONTENT_FOLDER}`] : []),
        ...pin.directories
          .filter(folder => folder.startsWith('/') && [...folder].every(letter => letter.charCodeAt(0) >= 32))
          .map(folder => `--add-dir=${folder}`),
      ];

/**
 * The level a launch puts on Claude's command line: the one that was picked for the ferret, else the `effortLevel` of the
 * person's own settings items. A settings item that carries its own `--effort` flag keeps it where nothing was picked.
 */
export const launchEffort = (
  picked: string | undefined,
  settings: ReadonlyMap<string, SettingsItem>,
): string | undefined => {
  const flagged = settingsFlags(settings).some(word => word === '--effort' || word.startsWith('--effort='));
  const own = settingsDocument({ settings, hooks: new Map() }).effortLevel;
  return launchReasoningEffort(picked, flagged ? undefined : reasoningLevel(own));
};

export interface CommandInputs {
  readonly binary: string;
  /** The login hands Claude a 1-year token: the child shell runs {@link TOKEN_FD_SCRIPT} ahead of the seed (see {@link HomeInputs.tokenLogin}). */
  readonly tokenLogin?: boolean | undefined;
  /** The settings items' launch flags ({@link settingsFlags}): passed first, so every flag the launch sets wins. */
  readonly flags?: readonly string[] | undefined;
  /** The ferret's home, which is Claude's `CLAUDE_CONFIG_DIR`. */
  readonly home: string;
  readonly permissionMode: HarnessConfig['permissionMode'];
  readonly model?: string | undefined;
  /** The reasoning level this launch runs on ({@link launchEffort}); absent: the model's own default. */
  readonly effort?: string | undefined;
  /** Ferretry's message channel is loaded (see {@link HomeInputs.channels}): its flag is on the argv and its marker is in the tools server's environment. */
  readonly channels?: boolean | undefined;
  /** `HarnessConfig.dangerousRmWaiver`: with bypass mode, the one way the full dangerous-rm waiver is set. */
  readonly dangerousRmWaiver?: HarnessConfig['dangerousRmWaiver'] | undefined;
  /** The conversation id: assigned at a start (Claude takes `--session-id`), named at a resume. */
  readonly conversation: { readonly kind: 'new' | 'resume'; readonly id: string };
  /** The absolute folders Ferrets lets this ferret read without asking (`LaunchSpec.readable`). */
  readonly readable?: readonly string[] | undefined;
  /** The approved project settings the launch is pinned to ({@link projectPinOf}); absent: Claude reads the project's own files. */
  readonly pin?: ProjectPin | undefined;
  /** Pack mode is on for this launch (`FY_PACK=1`): the helper tools are refused too ({@link claudeDisallowedToolsFlag}). */
  readonly helpersOff?: boolean | undefined;
}

/**
 * What lets the agent open the folders it is pointed into to read what it was sent WITHOUT ASKING, and lets it do
 * nothing else there (today's `handoffReadArguments`, copied). Every one of them is outside the agent's working folder,
 * so Claude Code asks before reading a turn document or an attached image (in `default` and `acceptEdits`; `auto` hands
 * it to its classifier), which stops an agent at its first turn to ask permission to read it. A `Read(…)` allow rule
 * answers read checks only: Claude never derives a write from it, unlike `--add-dir`. The `//` prefix is Claude's
 * spelling of an absolute path (a single `/` is relative to the settings file), and the `=` form keeps the variadic
 * flag from swallowing the arguments after it. A folder that is not absolute is never allowed.
 */
export function readAllowArguments(folders: readonly string[]): readonly string[] {
  return folders.filter(folder => folder.startsWith('/')).map(folder => `--allowedTools=Read(/${folder}/**)`);
}

/**
 * The argv that starts Claude in a home. `env` carries the one variable the home needs, so the Vault-resolved
 * environment the runner starts it with stays whole; Claude then starts through the child-side API-key seed
 * (`api-key-seed.ts`), a fixed `sh -c` script that reads the key only from its own environment and `exec`s claude.
 * The model goes LAST among the flags so the daemon's explicit decision wins; the permission mode is `auto` (ask
 * before anything risky) or `bypassPermissions`.
 */
export function launchCommand(inputs: CommandInputs): readonly string[] {
  const waiver = rmWaiverApplies(inputs.dangerousRmWaiver ?? false, inputs.permissionMode) ? CLAUDE_RM_WAIVER_ENV : {};
  const pinned = inputs.pin === undefined ? {} : PIN_MEMORY_ENV;
  const fixed = Object.entries({
    ...CLAUDE_HOME_ENV,
    ...CLAUDE_PROMPT_ENV,
    ...CLAUDE_AUTH_FAIL_ENV,
    ...waiver,
    ...pinned,
  }).map(([name, value]) => `${name}=${value}`);
  // `-u` first: `env` takes its options before the assignments.
  const unset = CLAUDE_UNSET_ENV.flatMap(name => ['-u', name]);
  return [
    'env',
    ...unset,
    `CLAUDE_CONFIG_DIR=${inputs.home}`,
    ...fixed,
    ...(inputs.tokenLogin === true
      ? [
          API_KEY_SEED_SHELL,
          '-c',
          `${TOKEN_FD_SCRIPT}\n${API_KEY_SEED_SCRIPT}`,
          API_KEY_SEED_NAME,
          ...claudeCommand(inputs),
        ]
      : seededCommand(claudeCommand(inputs))),
  ];
}

/**
 * On EVERY Claude launch: after an unrecovered 401 Claude exits within two minutes, instead of sitting signed out in a pane
 * (`CLAUDE_CODE_AUTH_FAIL_EXIT_MS`; read in 2.1.327, where it acts only in a session Claude treats as a remote child — so
 * what it does for a ferret is a guess, G). Outside the launch-settings fingerprint like {@link CLAUDE_PROMPT_ENV}.
 */
export const CLAUDE_AUTH_FAIL_ENV = { CLAUDE_CODE_AUTH_FAIL_EXIT_MS: '120000' } as const;

/**
 * The variable a Claude 1-year token login's `${secret:NAME}` reference is delivered under: Logins' launch environment sets
 * it (`logins/daemon/lib/kinds.ts`, the same literal, each pinned by a test), the Vault resolves it into THIS shell's
 * environment, and the script below takes it out again. The name is one core ADMITS (security review 1, H1): core drops every
 * `FY_`-prefixed login variable and `HOME` / `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, so neither prefix nor those names may be used.
 */
export const CLAUDE_TOKEN_HANDOFF_ENV = 'CLAUDE_FY_TOKEN_HANDOFF';

/**
 * THE TOKEN'S LAST HOP: environment → an anonymous pipe → Claude, and gone from the environment before Claude starts.
 *
 * Runs in the same child shell as the API-key seed (so the exec chain a first turn is typed into is unchanged), ahead of it.
 * With the variable unset it does nothing but `unset`. With it set, IN THIS ORDER:
 *
 * 1. a here-document is opened as fd 3. A shell hands a short here-document to the child as an ANONYMOUS PIPE (dash, and
 *    bash 5.1 and later; measured with dash on this box), so no file with the token in it exists. It is a pipe and not a
 *    FIFO on purpose: Claude opens `/proc/self/fd/3` (read in 2.1.327), and opening a FIFO that way blocks until a writer
 *    appears, where an anonymous pipe does not (measured: the FIFO version hung);
 * 2. the variable is removed from the tmux SESSION environment (tmux copied it there and keeps it, even after the pane dies,
 *    where every client of the ferret socket can read it with `show-environment`) and then UNSET from this shell. This runs
 *    BEFORE any check that can stop the launch, and it FAILS CLOSED: inside tmux, if the clear does not succeed (no `tmux`
 *    on this pane's PATH, or tmux refuses) the launch stops before Claude starts, rather than leave the token there. The
 *    daemon clears it from its side too (right after the session is made), so this is the second of two clears;
 * 3. Claude is told `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR=3`. Without `/proc` (macOS) the launch STOPS rather than start
 *    a pane that would sit signed out;
 *
 * `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` is deliberately NOT set (security review 2, H3; MEASURED with bwrap 0.13.1): it forces the
 * permission mode to `default` and writes 18 empty mount-point files into the ferret's folder, and it protects nothing here
 * because the token is never in Claude's environment (it comes from fd 3, which Claude drains).
 *
 * `unset` does NOT rewrite a process's original environment block: `/proc/<this shell's pid>/environ` (readable by the same
 * user) keeps the token UNTIL THIS SHELL `exec`s Claude (security review 1, L1), which is milliseconds because a token launch
 * runs no `jq`. Claude's own environment never holds it. The token was never in an argv. A shell trace is switched off
 * first, as in the seed. Nothing here is interpolated from outside: it is a constant.
 */
export const TOKEN_FD_SCRIPT = [
  'set +x',
  `if [ -n "\${${CLAUDE_TOKEN_HANDOFF_ENV}:-}" ]; then`,
  '  exec 3<<FY_TOKEN_END',
  `$${CLAUDE_TOKEN_HANDOFF_ENV}`,
  'FY_TOKEN_END',
  // $TMUX names the server this pane lives on; outside tmux there is no session environment to clear.
  '  if [ -n "${TMUX:-}" ]; then',
  `    if ! command -v tmux >/dev/null 2>&1 || ! tmux set-environment -u ${CLAUDE_TOKEN_HANDOFF_ENV} >/dev/null 2>&1; then`,
  `      unset ${CLAUDE_TOKEN_HANDOFF_ENV}`,
  '      echo "claude-code: the sign-in token could not be removed from the tmux session environment; this ferret was not started." >&2',
  '      exit 1',
  '    fi',
  '  fi',
  `  unset ${CLAUDE_TOKEN_HANDOFF_ENV}`,
  '  if [ ! -d /proc/self/fd ]; then',
  '    echo "claude-code: a Claude token login needs /proc (Linux); this ferret was not started." >&2',
  '    exit 1',
  '  fi',
  '  CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR=3',
  '  export CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'fi',
  `unset ${CLAUDE_TOKEN_HANDOFF_ENV}`,
].join('\n');

/** Claude itself and its flags: what the seed `exec`s. */
function claudeCommand(inputs: CommandInputs): readonly string[] {
  const itemFlags = launchFlagsKept(inputs.flags ?? []);
  return [
    inputs.binary,
    // The items' flags come BEFORE every flag the launch sets: Claude takes the last of a repeated flag, and the ones the
    // launch decides (permission mode, conversation, settings and MCP files) are dropped from them (`launchFlagsKept`).
    ...itemFlags,
    // A flag the items leave valueless at their end (`--model`, `--add-dir`) takes the NEXT word whatever it is. This
    // disposable copy of the overlay, one attached word, is what it takes; the real pair after it is never eaten.
    ...(itemFlags.length === 0 ? [] : [`--settings=${inputs.home}/${HOME_FILES.overlay}`]),
    ...pinFlags(inputs.pin, inputs.home),
    // The channel's flag, with `=` (the option takes several servers; a bare one would swallow the arguments after it).
    ...(inputs.channels === true ? [CLAUDE_CHANNELS_FLAG] : []),
    '--settings',
    `${inputs.home}/${HOME_FILES.overlay}`,
    '--permission-mode',
    inputs.permissionMode === 'skip' ? 'bypassPermissions' : 'auto',
    claudeDisallowedToolsFlag(inputs.helpersOff === true),
    // The merged MCP catalog is the ONLY source (REG-W1): Claude reads no `.mcp.json`, user or local list of its own, so a
    // repository's server runs only once approved, and under the name and on/off switch the catalog gave it. Always set,
    // and the file named below always holds at least Ferretry's own tools server.
    CLAUDE_STRICT_MCP_FLAG,
    // Always: the file always holds Ferretry's tools server.
    '--mcp-config',
    `${inputs.home}/${HOME_FILES.mcp}`,
    inputs.conversation.kind === 'new' ? '--session-id' : '--resume',
    inputs.conversation.id,
    ...readAllowArguments(inputs.readable ?? []),
    ...(inputs.effort === undefined ? [] : startupEffortArguments(inputs.effort)),
    ...(inputs.model === undefined ? [] : startupModelArguments(inputs.model)),
  ];
}

/** Claude takes MCP servers only from `--mcp-config` (the merged catalog), ignoring `.mcp.json` and every settings list. */
export const CLAUDE_STRICT_MCP_FLAG = '--strict-mcp-config';

/**
 * The question tool (owner !A527, again 2026-11-17: "make sure ferrets dont use question tool"): WITHHELD from EVERY ferret,
 * interactive or auto, with no setting to turn it back on, so none stops on a form only the pane shows; an agent asks
 * through the agenda instead. Not part of the fixed layer's fingerprint, so it never reads a ferret as outdated.
 */
/** The question tool's name: withheld from every ferret (see {@link claudeDisallowedToolsFlag}). */
const CLAUDE_QUESTION_TOOL = 'AskUserQuestion';

/**
 * The tools that start a helper of Claude's own, refused while Pack mode is on (owner point 92, 2026-12-26): `Task` is the
 * name in 2.1.353, `Agent` its newer one, `Workflow` runs helpers too. MEASURED on 2.1.353: with these three denied the
 * start's tool list has no `Task` and no `Workflow`, and `WebFetch` and `WebSearch` stay.
 */
export const CLAUDE_HELPER_TOOLS: readonly string[] = ['Task', 'Agent', 'Workflow'];

/** The variable Pack sets to `1` at every launch of a ferret in Pack mode (`packs/daemon/lib/hooks.ts`). */
export const CLAUDE_PACK_ENV = 'FY_PACK';

/**
 * THE one list of refused tools: the question tool always, the helper tools too when `helpersOff` (Pack mode on). One flag
 * with a comma list; a person's own `--disallowed-tools` stays on the line beside it (MEASURED: repeated flags ADD).
 */
export const claudeDisallowedToolsFlag = (helpersOff: boolean): string =>
  `--disallowed-tools=${[CLAUDE_QUESTION_TOOL, ...(helpersOff ? CLAUDE_HELPER_TOOLS : [])].join(',')}`;

/** The flag with no helpers refused: what every ferret outside Pack mode gets, as before. */
export const CLAUDE_NO_QUESTIONS_FLAG = claudeDisallowedToolsFlag(false);
