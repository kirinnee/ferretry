/**
 * Native Codex readings for Warden (pieces 25/21), carried by the same caller-authenticated core route as Claude.
 * These are per-launch config overrides: no runtime component, owner home or project file is rewritten.
 * Codex runs a hook only once it is trusted, so the same override carries the trust entry of these six texts and of nothing
 * else (owner's yes, 2026-12-22; docs/harness-dialogs.md). Ordinary Codex hook review still applies to every other hook.
 * Sources: codex rust-v0.170.0 hooks/src/lib.rs, hooks/src/engine/discovery.rs, hooks/src/config_rules.rs and learn.chatgpt.com/docs/hooks.
 * Codex has no Notification/idle hook. Stop means turn-done, never a fabricated waiting-idle reading. Its PostCompact
 * is the exact completion event, unlike Claude's SessionStart:compact. The shared contract has no start/tool kind yet.
 */
import { createHash } from 'node:crypto';
import type { FerretSignalKind } from '@ferretry/core-ferrets/contract';
import { launchFlagsKept } from '../../contract/index.ts';
import { tomlInline } from './toml.ts';
import { compareVersions } from './update/version.ts';
import { taskAskCommand } from './task-hook.ts';

/**
 * The only folders the report takes `curl` from: those only the system's own administrator can write. A hook runs outside the sandbox
 * a ferret's own commands may be in, so nothing on the ferret's `PATH` is ever run; without a `curl` here the report does nothing.
 * One fixed text, the same on every machine: the approval is of the text.
 */
const SYSTEM_FOLDERS = ['/usr/bin', '/bin', '/run/current-system/sw/bin'] as const;

/** The programs a report can run; the daemon says so once when a machine has none of them. */
export const SYSTEM_CURLS: readonly string[] = SYSTEM_FOLDERS.map(folder => `${folder}/curl`);

/** A silent best-effort report: bounded background curl, no event input read, credential only on stdin, never argv. */
export const codexSignalCommand = (kind: FerretSignalKind): string =>
  [
    'set +x',
    `PATH="${SYSTEM_FOLDERS.join(':')}"`,
    'token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    '[ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1 || exit 0',
    // A credential containing curl-config syntax is not a credential we can safely transmit. Refuse without output.
    'case "$token" in *[!A-Za-z0-9_-]*) exit 0 ;; esac',
    `{ printf 'header = "Authorization: Bearer %s"\\n' "$token" | curl --disable --config - --unix-socket "$home/run/fyd.sock" --url http://localhost/v1/ferrets/hook-event --request POST --header 'Content-Type: application/json' --data '{"kind":"${kind}"}' --connect-timeout 1 --max-time 2 --silent --output /dev/null; } </dev/null >/dev/null 2>&1 &`,
    'exit 0',
  ].join('\n');

const report = (kind: FerretSignalKind) =>
  ({ hooks: [{ type: 'command', command: codexSignalCommand(kind) }] }) as const;

/** Only native events: PermissionRequest observes the prompt and prints no approval decision. */
export const CODEX_SIGNAL_HOOKS = {
  Stop: [report('turn-done')],
  PermissionRequest: [report('waiting-permission')],
  PreCompact: [report('compaction-start')],
  PostCompact: [report('compaction-done')],
  UserPromptSubmit: [{ hooks: [{ type: 'command', command: taskAskCommand('prompt', SYSTEM_FOLDERS.join(':')) }] }],
  // core/src/tools/hook_names.rs (0.170–0.174): exec_command and legacy shell use the canonical hook name Bash.
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: taskAskCommand('hand-over', SYSTEM_FOLDERS.join(':')) }] }],
} as const;

type SignalEvent = keyof typeof CODEX_SIGNAL_HOOKS;

/** How Codex spells each event inside a trust entry (hooks/src/lib.rs, `hook_event_key_label`). */
const EVENT_LABELS: Readonly<Record<SignalEvent, string>> = {
  Stop: 'stop',
  PermissionRequest: 'permission_request',
  PreCompact: 'pre_compact',
  PostCompact: 'post_compact',
  UserPromptSubmit: 'user_prompt_submit',
  PreToolUse: 'pre_tool_use',
};

/** Where Codex says a hook given on the command line was declared. */
const SESSION_FLAGS = '/<session-flags>/config.toml';

/**
 * Codex's hash of one hook: SHA-256 of its normalised definition as JSON with sorted keys (config/src/fingerprint.rs), an absent
 * timeout read as 600 s. Computed from OUR text, never copied from an answer of Codex's: a hash that was read back would approve
 * whatever stood there.
 */
const trustedHash = (event: SignalEvent, command: string): string => {
  const definition = {
    event_name: EVENT_LABELS[event],
    hooks: [{ async: false, command, timeout: 600, type: 'command' }],
    ...(event === 'PreToolUse' ? { matcher: 'Bash' } : {}),
  };
  return `sha256:${createHash('sha256').update(JSON.stringify(definition), 'utf8').digest('hex')}`;
};

const commandOf = (event: SignalEvent): string => CODEX_SIGNAL_HOOKS[event][0].hooks[0].command;

const signalEvents = Object.keys(CODEX_SIGNAL_HOOKS) as SignalEvent[];

/** The six trust entries, given how many hook groups of the person's stand before ours on each event. */
const signalHookTrust = (
  groupsBefore: (event: SignalEvent) => number,
): Readonly<Record<string, { readonly trusted_hash: string }>> =>
  Object.fromEntries(
    signalEvents.map(event => [
      `${SESSION_FLAGS}:${EVENT_LABELS[event]}:${String(groupsBefore(event))}:0`,
      // Only the hash, never `enabled`: Codex merges the entry field by field, so a person's own "off" stays off.
      { trusted_hash: trustedHash(event, commandOf(event)) },
    ]),
  );

const table = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** Reproduce the settings override layer before adding anything: a repeated key replaces, dotted keys set a child. Throws on no TOML. */
function settingsHooks(flags: readonly string[]): Record<string, unknown> | undefined {
  let hooks: unknown = {};
  for (const word of launchFlagsKept(flags)) {
    const assignment = word.startsWith('--config=')
      ? word.slice('--config='.length)
      : word.startsWith('-c')
        ? // Codex's argument parser takes `-c=key=value` as `-ckey=value`.
          word.slice(2).replace(/^=/u, '')
        : '';
    // U+0085 is blank to Codex and not to `\s`.
    const key = assignment.split('=', 1)[0]?.replace(/["'\s\u0085]/gu, '') ?? '';
    if (key !== 'hooks' && !key.startsWith('hooks.')) continue;
    // Codex splits CLI paths on literal dots; TOML key unquoting would give an ignored key a different meaning.
    if (assignment.slice(0, assignment.indexOf('=')).trim() !== key) return undefined;
    // `1.0` reads as `1` here and would be written back as an integer: another hook to Codex, so the person's yes to it is lost.
    if (/\d[.eE]/u.test(assignment.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/gu, ''))) return undefined;
    const parsed = Bun.TOML.parse(assignment) as Record<string, unknown>;
    if (Object.keys(parsed).length !== 1 || !table(parsed.hooks)) return undefined;
    if (key === 'hooks') hooks = parsed.hooks;
    else {
      // Deeper paths or quoted dotted names cannot be reproduced as an event-array replacement safely.
      if (!/^hooks\.[A-Za-z_]+$/u.test(key) || !table(hooks)) return undefined;
      const event = key.slice('hooks.'.length);
      if (Object.keys(parsed.hooks).length !== 1 || !Object.hasOwn(parsed.hooks, event)) return undefined;
      hooks = { ...hooks, [event]: parsed.hooks[event] };
    }
  }
  return table(hooks) && Object.values(hooks).every(Array.isArray) ? hooks : undefined;
}

/** Profile handlers stay first and unchanged. If their override cannot be understood, omit only our optional group. */
export const codexSignalArguments = (version: string | undefined, flags: readonly string[] = []): readonly string[] => {
  // All four events are verified in 0.170. Older/unknown binaries keep launching without unsupported overrides.
  const comparison = version === undefined ? undefined : compareVersions(version, '0.170.0');
  if (comparison !== 0 && comparison !== 1) return [];
  try {
    // 0.170 discovers each config layer independently (hooks/src/engine/discovery.rs:156-216).
    // File hooks already run from their own layer; copying them here leaks commands into argv and runs them twice.
    const hooks = settingsHooks(flags);
    if (hooks === undefined) return [];
    const theirs = (event: SignalEvent) => (hooks[event] as readonly unknown[] | undefined) ?? [];
    const combined: Record<string, unknown> = { ...hooks };
    for (const event of signalEvents) combined[event] = [...theirs(event), ...CODEX_SIGNAL_HOOKS[event]];
    // Inside the one `hooks` table: `-c hooks.state."…"` would be split at every dot of the key.
    combined.state = signalHookTrust(event => theirs(event).length);
    const assignment = `hooks=${tomlInline(combined)}`;
    // The inline writer accepts JSON values; TOML dates and other opaque values must stay untouched. An integer too large to hold
    // exactly is refused by the parser itself.
    const written = (Bun.TOML.parse(assignment) as Record<string, unknown>).hooks;
    return JSON.stringify(written) === JSON.stringify(combined) ? ['-c', assignment] : [];
  } catch {
    // Whatever a settings item holds, it never stops a launch.
    return [];
  }
};

/** A hook nobody approved, placed before ours in the check below: Codex must go on asking about it. */
const STRANGER = { hooks: [{ type: 'command', command: 'exit 0' }] };

/** The overlay {@link codexSignalHooksTrusted} judges: exactly what a launch carries, with a stranger's hook before ours. */
export const codexSignalCheckArguments = (version: string): readonly string[] =>
  codexSignalArguments(version, ['-c', `hooks.Stop=${tomlInline([STRANGER])}`]);

/**
 * Whether this Codex reads {@link codexSignalCheckArguments} as meant, from its answer to `hooks/list`: our six trusted and on,
 * each at its place with our text, and the stranger's hook not trusted. Anything else, an answer in another shape included, is a no.
 */
export const codexSignalHooksTrusted = (result: unknown): boolean => {
  const data = table(result) ? result.data : undefined;
  if (!Array.isArray(data)) return false;
  const listed = data.flatMap(entry => (table(entry) && Array.isArray(entry.hooks) ? entry.hooks : [])).filter(table);
  const only = (key: string) => {
    const found = listed.filter(hook => hook.key === key);
    return found.length === 1 ? found[0] : undefined;
  };
  const before = (event: SignalEvent) => (event === 'Stop' ? 1 : 0);
  const ours = signalEvents.every(event => {
    const hook = only(`${SESSION_FLAGS}:${EVENT_LABELS[event]}:${String(before(event))}:0`);
    return hook?.trustStatus === 'trusted' && hook.enabled === true && hook.command === commandOf(event);
  });
  return ours && only(`${SESSION_FLAGS}:${EVENT_LABELS.Stop}:0:0`)?.trustStatus === 'untrusted';
};
