/** Copied from the current account fixed layer: machine permission, trust, notices and terminal mode. */
import type { HarnessConfig } from '../../contract/index.ts';
import { FERRETRY_MCP_ARGS, FERRETRY_MCP_ENV_VARS, FERRETRY_MCP_SERVER } from '@ferretry/plugin-runtimes/contract';
import { tomlInline, tomlString } from './toml.ts';

const CODEX_PERMISSIONS = {
  auto: { approvalPolicy: 'on-request', sandboxMode: 'workspace-write' },
  skip: { approvalPolicy: 'never', sandboxMode: 'danger-full-access' },
} as const;

const CODEX_HIDDEN_NOTICES = [
  'hide_full_access_warning',
  'hide_world_writable_warning',
  'hide_rate_limit_model_nudge',
  'hide_gpt5_1_migration_prompt',
  'hide_gpt-5.1-codex-max_migration_prompt',
] as const;

/**
 * Top-level `config.toml` keys of the ferret's OWN home that a setting of the person's (a settings item) may still
 * override: written only when no selected item says otherwise. O11b, Codex 0.166.0 binary strings:
 * `check_for_update_on_startup = false` is the "Update available" screen, which a ferret must never stop on (Ferretry
 * applies updates). It sits outside the launch fingerprint, which is the arguments above.
 */
export const CODEX_CONFIG_DEFAULTS = { check_for_update_on_startup: false } as const;

/**
 * The launch's permission as EXPLICIT flags, attached so no word before them can take either as its value. Codex refuses a
 * repeated `--ask-for-approval` or `--sandbox` (and `--full-auto` / `--yolo` / the bypass switch beside them), so a
 * settings item that slipped one past `launchFlagsKept` makes the start fail instead of loosening it, and an explicit
 * flag outranks a `-c` pair or a profile. Deliberately NOT part of {@link codexFixedArguments}: the `permission-mode`
 * section of the launch record already fingerprints the mode these spell.
 */
export function codexPermissionArguments(permissionMode: HarnessConfig['permissionMode']): readonly string[] {
  const { approvalPolicy, sandboxMode } = CODEX_PERMISSIONS[permissionMode];
  return [`--ask-for-approval=${approvalPolicy}`, `--sandbox=${sandboxMode}`];
}

/**
 * The folder a ferret works in and each folder above it (not `/`), nearest first. Codex takes a project's `.codex/config.toml`
 * files from the nearest `.git` (its top) down to the folder, and loads the ones above the folder only when that top is trusted
 * (measured, codex-cli 0.170.0). Ferretry does not know where the top is without reading the disk, and a top it missed stays
 * trusted by a host-imported `[projects."<top>"]`; so every folder above is named.
 */
export function codexProjectFolders(cwd: string): readonly string[] {
  const folders: string[] = [];
  let at = cwd.replace(/\/+$/u, '');
  while (at !== '' && at !== '/') {
    folders.push(at);
    at = at.slice(0, Math.max(at.lastIndexOf('/'), 0));
  }
  return folders;
}

/**
 * The `-c projects={…}` that narrows Codex's project layer to ONE file: the ferret's own folder is trusted (so Codex never asks
 * the trust question — measured: marking it `untrusted` instead stops every launch at a "Folder access · Open restricted"
 * screen), and each folder above it is marked `untrusted`, over any host-imported trust. Measured with a host config that trusts
 * the repository's top: Codex then loads `<folder>/.codex/config.toml` and no file of a folder above it, still reads
 * `AGENTS.md` at every level, and asks nothing. The one file left is the one the catalog reads and blocks
 * (docs/mcp-scopes.md › What Codex loads from a repository).
 */
export const codexProjectTrustOverride = (cwd: string): string =>
  `projects={${codexProjectFolders(cwd)
    .map((folder, at) => `${tomlString(folder)}={trust_level="${at === 0 ? 'trusted' : 'untrusted'}"}`)
    .join(',')}}`;

export function codexFixedArguments(permissionMode: HarnessConfig['permissionMode'], cwd: string): readonly string[] {
  const { approvalPolicy, sandboxMode } = CODEX_PERMISSIONS[permissionMode];
  return [
    '-c',
    `approval_policy=${tomlString(approvalPolicy)}`,
    '-c',
    `sandbox_mode=${tomlString(sandboxMode)}`,
    '-c',
    codexProjectTrustOverride(cwd),
    '--no-alt-screen',
    // Every launch keeps the sign-in in a FILE: one moved into a keyring is one the link in this home cannot reach. A `-c`
    // outranks a settings item that says `keyring`.
    '-c',
    `cli_auth_credentials_store=${tomlString('file')}`,
    '-c',
    `notice={${CODEX_HIDDEN_NOTICES.map(key => `${/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key)}=true`).join(',')}}`,
  ];
}

/**
 * Codex gates `request_user_input` outside Plan mode behind this feature (copied from the Runtimes wrapper's
 * `CODEX_QUESTIONS_FEATURE`): no ferret is given it, so it is only ever named here to be turned off.
 */
export const CODEX_QUESTIONS_FEATURE = 'default_mode_request_user_input';

/**
 * The question tool (owner !A527, again 2026-11-17: "make sure ferrets dont use question tool"): NEVER enabled, for any
 * ferret, with no setting to turn it back on, so Codex keeps `request_user_input` to its Plan mode and a ferret asks
 * through the agenda.
 *
 * "Not enabled" is an explicit OFF, never just an omitted `--enable`: a runtime-selected settings component may carry
 * `features.default_mode_request_user_input = true`, which `prepareHome` writes into `config.toml`, and an omitted flag
 * would leave the tool on. `-c features.<name>=false` is the spelling because a `-c` override always beats
 * `config.toml` and it is the form this repo's fixtures already launch Codex with (`-c model=…`, `-c projects=…`);
 * no doc or fixture here shows `--disable`, so it is not relied on.
 *
 * Deliberately NOT part of {@link codexFixedArguments}, whose fingerprint is the launch record's `fixed-layer`
 * section, so a change can never make a recorded launch read as outdated.
 */
export const CODEX_QUESTIONS_OFF: readonly string[] = ['-c', `features.${CODEX_QUESTIONS_FEATURE}=false`];

/** The Codex switch that decides whether a command may run in a LOGIN shell. */
export const CODEX_LOGIN_SHELL_KEY = 'allow_login_shell';

/**
 * No login shell for the ferret's commands. Codex runs a command in a login shell unless the model passes `login: false`,
 * and a person's profile there can put another folder first in PATH: on a machine that keeps another version's `fy` in
 * such a folder, `fy signal done` reached THAT version's daemon ("unauthorized") and its lead waited for ever. With the
 * switch off Codex rejects `login = true` and an omitted `login` runs a non-login shell, so the command sees the PATH the
 * pane was started with, where the ferret's own `fy` is first. The price: a variable that only a login profile sets is
 * not seen (keep login shells with `allow_login_shell = true` in the Codex settings chosen for the runtime).
 *
 * Passed on a launch (start, resume, revive; the TUI and the app-server of a protocol launch) ONLY where `LoginShellProbe`
 * (`adapters/login-shell.ts`) proved that a login shell of this user finds another `fy` than the ferret's own, and not when the chosen
 * settings name the key themselves ({@link settingsNameLoginShell}). Deliberately NOT part of {@link codexFixedArguments},
 * like {@link CODEX_QUESTIONS_OFF}: its fingerprint must not read a recorded launch as outdated.
 */
export const CODEX_LOGIN_SHELL_OFF: readonly string[] = ['-c', `${CODEX_LOGIN_SHELL_KEY}=false`];

/**
 * Ferretry's own tools server (`fy mcp serve`) as the reserved `mcp_servers.ferretry` table, on EVERY launch: without it a
 * Codex ferret has no Ferretry tools at all. The FULL table is pinned (command, args, env_vars and `enabled`): a `-c`
 * override beats `config.toml`, but it MERGES into a table of the same name rather than replacing it (measured on Codex
 * 0.170.0 with a `config.toml` holding `enabled = false` and an `env` table: both survived a whole-table override), so a
 * runtime's own table of that name cannot swap the command or arguments, and the keys the pin does not name are removed from
 * the home's `config.toml` by `settingsDocument` instead. `enabled = true` is pinned beside a command because Codex refuses
 * to start on a server with no command (a bare `enabled` pin was tried and dropped).
 *
 * The pane's credential is NEVER here: `env_vars` names variables Codex copies from its own environment into the server,
 * so `FY_SESSION_TOKEN` reaches it through the environment the daemon started the pane with, never through argv.
 *
 * Deliberately NOT part of {@link codexFixedArguments}, like {@link CODEX_QUESTIONS_OFF}: the launch record's
 * `fixed-layer` section fingerprints that function, and this one names the `fy` path a machine may move, so folding it in
 * would read every recorded launch as outdated the day a path or the argument list changed.
 */
export function codexToolsServerArguments(fyCommand: string): readonly string[] {
  const set = (field: string, text: string): readonly string[] => [
    '-c',
    `mcp_servers.${FERRETRY_MCP_SERVER}.${field}=${text}`,
  ];
  return [
    ...set('command', tomlString(fyCommand)),
    ...set('args', tomlInline(FERRETRY_MCP_ARGS)),
    ...set('env_vars', tomlInline(FERRETRY_MCP_ENV_VARS)),
    ...set('enabled', 'true'),
  ];
}
