/**
 * WHAT CLAUDE TELLS THE DAEMON ABOUT ITS OWN FERRET (Warden piece 25a, owner 2026-12-10: "yes" to one small hook per
 * harness that reports state). Claude's own hooks are the exact signal for the moments a pane parser can only guess at:
 * the turn is done, a permission prompt is waiting, the context is being compacted. Each hook runs ONE command, which
 * posts a kind word to the daemon, and the Warden then sweeps at once instead of at the next minute.
 *
 * - `Stop` -> `turn-done`;
 * - `Notification` with the matcher `permission_prompt` -> `waiting-permission`, and `idle_prompt` -> `waiting-idle`
 *   (the matchers are Claude's own `notification_type` values; the notification's message, which can quote a command,
 *   is never read);
 * - `PreCompact` -> `compaction-start`, and `SessionStart` with the matcher `compact` -> `compaction-done`, each beside
 *   the print hook of `./compaction.ts` (hooks of one event run side by side, and this one prints nothing).
 *
 * The hooks live in the same per-launch `--settings` overlay as the compaction ones (`./fixed-layer.ts`), so they exist
 * only in a ferret's own launch and never in the owner's `~/.claude` or in a repo's settings.
 *
 * THE COMMAND (the same one for every kind, only the word differs) is built to never get in the harness's way:
 * - it speaks as the ferret: the credential `fy` uses in its pane (`FY_SESSION_TOKEN`), read from the environment the
 *   hook inherits, and given to `curl` through its standard input as a config, so it is never on a command line (`ps`);
 * - it dials the daemon's own Unix socket under `FY_HOME` (the variable every launch hands the pane), so it needs no
 *   port, no run record to parse and no `fy`;
 * - the `curl` runs in the background with a 2 s ceiling and every stream closed, so the hook returns at once whether the
 *   daemon is up, down, restarting or slow;
 * - it exits 0 on every path, including a pane without a credential, a home or a `curl`. A report that does not arrive
 *   costs the Warden one minute (its timer), nothing else.
 *
 * The body is only `{"kind": …}`: the daemon decides WHICH ferret from the credential and WHEN from its own clock, and
 * refuses a body that says anything more.
 */

import type { FerretSignalKind } from '@ferretry/core-ferrets/contract';

/** The route the report goes to: a ferret's own, whatever its id (`POST /v1/ferrets/hook-event`). */
const REPORT_URL = 'http://localhost/v1/ferrets/hook-event';

/** The `curl` config, one option per line: a `%s` for the home and one for the credential, filled by `printf`. */
const CONFIG = [
  'unix-socket = "%s/run/fyd.sock"',
  `url = "${REPORT_URL}"`,
  'request = "POST"',
  'header = "Authorization: Bearer %s"',
  'header = "Content-Type: application/json"',
  'data = "{\\\\"kind\\\\":\\\\"%s\\\\"}"',
  'connect-timeout = 1',
  'max-time = 2',
  'silent',
  'output = "/dev/null"',
].join('\\n');

/** The shell command of one report: exits 0 at once on every path. */
export const claudeSignalCommand = (kind: FerretSignalKind): string =>
  [
    'token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    '[ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1 || exit 0',
    `{ printf '${CONFIG}\\n' "$home" "$token" '${kind}' | curl -K - ; } >/dev/null 2>&1 &`,
    'exit 0',
  ].join('\n');

const hook = (kind: FerretSignalKind) => ({ type: 'command', command: claudeSignalCommand(kind) }) as const;

/** The matcher a `Notification` hook takes: Claude's own `notification_type`. */
export const CLAUDE_PERMISSION_MATCHER = 'permission_prompt';
export const CLAUDE_IDLE_MATCHER = 'idle_prompt';

/** The report hooks of one launch, by Claude event. `PreCompact` and `SessionStart` are merged with the print hooks by the fixed layer. */
export const CLAUDE_SIGNAL_HOOKS = {
  Stop: [{ hooks: [hook('turn-done')] }],
  Notification: [
    { matcher: CLAUDE_PERMISSION_MATCHER, hooks: [hook('waiting-permission')] },
    { matcher: CLAUDE_IDLE_MATCHER, hooks: [hook('waiting-idle')] },
  ],
  PreCompact: [{ hooks: [hook('compaction-start')] }],
  SessionStart: [{ matcher: 'compact', hooks: [hook('compaction-done')] }],
} as const;

/** What a launch's hooks are: a list of matcher groups per Claude event. */
type Hooks = Readonly<Record<string, readonly unknown[]>>;

/**
 * The compaction print hooks and the report hooks together, event by event: a shared event (`PreCompact`,
 * `SessionStart`) keeps the print group first and adds the report group after it, so the order of the text a ferret reads is unchanged.
 */
export function withSignalHooks<Printed extends Hooks>(printed: Printed): Hooks {
  const events = new Set([...Object.keys(printed), ...Object.keys(CLAUDE_SIGNAL_HOOKS)]);
  return Object.fromEntries(
    [...events].map(event => [event, [...(printed[event] ?? []), ...((CLAUDE_SIGNAL_HOOKS as Hooks)[event] ?? [])]]),
  );
}
