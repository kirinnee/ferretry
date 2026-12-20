/**
 * Native Codex readings for Warden (pieces 25/21), carried by the same caller-authenticated core route as Claude.
 * These are per-launch config overrides: no runtime component, owner home or project file is rewritten, and ordinary
 * Codex hook review still applies. Sources: codex rust-v0.170.0 hooks/src/lib.rs and learn.chatgpt.com/docs/hooks.
 * Codex has no Notification/idle hook. Stop means turn-done, never a fabricated waiting-idle reading. Its PostCompact
 * is the exact completion event, unlike Claude's SessionStart:compact. The shared contract has no start/tool kind yet.
 */
import type { FerretSignalKind } from '@ferretry/core-ferrets/contract';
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

/** Session-layer inline hooks combine with runtime hooks.json through Codex's normal multi-source hook discovery. */
export const codexSignalArguments = (version: string | undefined): readonly string[] => {
  // All four events are verified in 0.170. Older/unknown binaries keep launching without unsupported overrides.
  const comparison = version === undefined ? undefined : compareVersions(version, '0.170.0');
  return comparison === 0 || comparison === 1 ? ['-c', `hooks=${tomlInline(CODEX_SIGNAL_HOOKS)}`] : [];
};
