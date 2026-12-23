/**
 * Native Codex readings for Warden (pieces 25/21), carried by the same caller-authenticated core route as Claude.
 * These are per-launch config overrides: no runtime component, owner home or project file is rewritten, and ordinary
 * Codex hook review still applies, so a launch adds them only once the owner said yes (`signalHooksTrusted`). Sources: codex rust-v0.170.0 hooks/src/lib.rs and learn.chatgpt.com/docs/hooks.
 * Codex has no Notification/idle hook. Stop means turn-done, never a fabricated waiting-idle reading. Its PostCompact
 * is the exact completion event, unlike Claude's SessionStart:compact. The shared contract has no start/tool kind yet.
 */
import type { FerretSignalKind } from '@ferretry/core-ferrets/contract';
import { launchFlagsKept } from '../../contract/index.ts';
import { tomlInline } from './toml.ts';
import { compareVersions } from './update/version.ts';

/** A silent best-effort report: bounded background curl, no event input read, credential only on stdin, never argv. */
export const codexSignalCommand = (kind: FerretSignalKind): string =>
  [
    'set +x',
    'token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    '[ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1 || exit 0',
    // A credential containing curl-config syntax is not a credential we can safely transmit. Refuse without output.
    'case "$token" in *[!A-Za-z0-9_-]*) exit 0 ;; esac',
    `{ printf 'header = "Authorization: Bearer %s"\\n' "$token" | curl --disable --config - --unix-socket "$home/run/fyd.sock" --url http://localhost/v1/ferrets/hook-event --request POST --header 'Content-Type: application/json' --data '{"kind":"${kind}"}' --connect-timeout 1 --max-time 2 --silent --output /dev/null; } </dev/null >/dev/null 2>&1 &`,
    'exit 0',
  ].join('\n');

const report = (kind: FerretSignalKind) => ({ hooks: [{ type: 'command', command: codexSignalCommand(kind) }] });

/** Only native events: PermissionRequest observes the prompt and prints no approval decision. */
export const CODEX_SIGNAL_HOOKS = {
  Stop: [report('turn-done')],
  PermissionRequest: [report('waiting-permission')],
  PreCompact: [report('compaction-start')],
  PostCompact: [report('compaction-done')],
} as const;

const table = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** Reproduce the settings override layer before adding anything: a repeated key replaces, dotted keys set a child. */
function settingsHooks(flags: readonly string[]): Record<string, unknown> | undefined {
  let hooks: unknown = {};
  for (const word of launchFlagsKept(flags)) {
    const assignment = word.startsWith('--config=')
      ? word.slice('--config='.length)
      : word.startsWith('-c')
        ? word.slice(2)
        : '';
    const key = assignment.split('=', 1)[0]?.replace(/["'\s]/gu, '') ?? '';
    if (key !== 'hooks' && !key.startsWith('hooks.')) continue;
    // Codex splits CLI paths on literal dots; TOML key unquoting would give an ignored key a different meaning.
    if (assignment.slice(0, assignment.indexOf('=')).trim() !== key) return undefined;
    try {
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
    } catch {
      return undefined;
    }
  }
  return table(hooks) && Object.values(hooks).every(Array.isArray) ? hooks : undefined;
}

/** Profile handlers stay first and unchanged. If their override cannot be understood, omit only our optional group. */
export const codexSignalArguments = (version: string | undefined, flags: readonly string[] = []): readonly string[] => {
  // All four events are verified in 0.170. Older/unknown binaries keep launching without unsupported overrides.
  const comparison = version === undefined ? undefined : compareVersions(version, '0.170.0');
  if (comparison !== 0 && comparison !== 1) return [];
  // 0.170 discovers each config layer independently (hooks/src/engine/discovery.rs:156-216).
  // File hooks already run from their own layer; copying them here leaks commands into argv and runs them twice.
  const hooks = settingsHooks(flags);
  if (hooks === undefined) return [];
  const combined = { ...hooks };
  for (const [event, groups] of Object.entries(CODEX_SIGNAL_HOOKS)) {
    combined[event] = [...((hooks[event] as readonly unknown[] | undefined) ?? []), ...groups];
  }
  try {
    const assignment = `hooks=${tomlInline(combined)}`;
    // The inline writer accepts JSON values; TOML dates/large integers and other opaque values must stay untouched.
    const original = JSON.stringify(combined, (_key, value: unknown) => {
      if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value))
        throw new Error('a hook integer cannot be represented unchanged');
      return value;
    });
    if (JSON.stringify((Bun.TOML.parse(assignment) as Record<string, unknown>).hooks) !== original) return [];
    return ['-c', assignment];
  } catch {
    return [];
  }
};
