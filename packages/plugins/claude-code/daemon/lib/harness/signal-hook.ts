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
 *   the print hook of `./compaction.ts` (hooks of one event run side by side, and this one prints nothing);
 * - `SessionStart` (every source) and `UserPromptSubmit` -> `conversation-seen` with the conversation id Claude hands every
 *   hook (`session_id`), so Ferretry can read the conversation the ferret is REALLY in when Claude goes on in another one by
 *   itself (its "Copy and continue" screen, `/clear`). See `claudeConversationCommand`.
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
 * The body is only `{"kind": …}` (a `conversation-seen` report adds `"conversation": <id>`): the daemon decides WHICH ferret
 * from the credential and WHEN from its own clock, and refuses a body that says anything more.
 */

import type { FerretSignalKind } from '@ferretry/core-ferrets/contract';

/** The route the report goes to: a ferret's own, whatever its id (`POST /v1/ferrets/hook-event`). */
const REPORT_URL = 'http://localhost/v1/ferrets/hook-event';

/**
 * The `curl` config, one option per line: a `%s` for the home, one for the credential and one inside the body, filled by
 * `printf` (which turns each `\\` back into the one backslash curl's config reads).
 */
const configOf = (body: string): string =>
  [
    'unix-socket = "%s/run/fyd.sock"',
    `url = "${REPORT_URL}"`,
    'request = "POST"',
    'header = "Authorization: Bearer %s"',
    'header = "Content-Type: application/json"',
    `data = "${body}"`,
    'connect-timeout = 1',
    'max-time = 2',
    'silent',
    'output = "/dev/null"',
  ].join('\\n');

/** A state report's config: the `%s` of its body is the kind word. */
const CONFIG = configOf('{\\\\"kind\\\\":\\\\"%s\\\\"}');
/** A conversation report's config: the kind word it always has, and the `%s` of its body is the conversation id. */
const CONVERSATION_CONFIG = configOf(
  '{\\\\"kind\\\\":\\\\"conversation-seen\\\\",\\\\"conversation\\\\":\\\\"%s\\\\"}',
);

/**
 * A hook that Claude runs for a BACKGROUND job (`/fork` runs in the background, outside the pane, with the same `--settings` hooks
 * and credential) says nothing at all: its `Stop` is not this ferret's turn ending, and its conversation is not this ferret's.
 * Claude sets `CLAUDE_JOB_DIR` in a background job and never in the pane. Every report command begins with this line.
 */
const NOT_A_BACKGROUND_JOB = '[ -z "${CLAUDE_JOB_DIR:-}" ] || exit 0';

/**
 * The shell command of one report: exits 0 at once on every path, and says nothing for a background job. `--disable` (it only
 * counts as the first word) keeps a person's `~/.curlrc` out: a `trace` in it would write the credential to a file.
 */
export const claudeSignalCommand = (kind: FerretSignalKind): string =>
  [
    NOT_A_BACKGROUND_JOB,
    'token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    '[ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1 || exit 0',
    `{ printf '${CONFIG}\\n' "$home" "$token" '${kind}' | curl --disable -K - ; } >/dev/null 2>&1 &`,
    'exit 0',
  ].join('\n');

/** How much of the payload Claude hands a hook on stdin is read: `session_id` is among its first keys, a prompt can be long. */
const STDIN_WINDOW_BYTES = 4096;

/**
 * The shell command of a CONVERSATION report (`SessionStart`, `UserPromptSubmit`): the same promises as
 * {@link claudeSignalCommand}, plus the ones its stdin makes.
 *
 * Claude hands every hook a JSON object on stdin with the conversation it is in (`session_id`). Only that id is sent: never
 * the prompt, the transcript path or any other field. It is taken with `sed` from the FIRST real `"session_id":"…"` key of the
 * first {@link STDIN_WINDOW_BYTES} bytes (no `jq`, no `fy`). A prompt that contains that very text cannot win: inside the JSON
 * its quotes are escaped, so the unescaped pattern never matches them, and the first real key stands before the prompt.
 * Only letters, digits and dashes are accepted; anything else sends nothing.
 *
 * The hook never waits on its stdin: the read is ONE `dd` read of at most that window, made by a background job on a copy of
 * the descriptor taken first (a background job would otherwise get `/dev/null`); the command itself exits 0 at once. The job
 * DRAINS the rest of the stream on EVERY path (a report, no report, a background job with `CLAUDE_JOB_DIR`, no credential) and
 * without waiting for `curl`, which is a job of its own, so a prompt of a megabyte never meets a closed pipe (Claude's write of
 * it would break); a stream that is never closed leaves only that one idle job. `LC_ALL=C` on every `sed`: a character cut at the window's
 * end is no valid text in a UTF-8 locale, and a `sed` that rejects the line finds no id.
 */
export const claudeConversationCommand = (): string =>
  [
    'exec >/dev/null 2>&1',
    // A closed or terminal stdin has nothing to read; a failed copy of it inside `exec` would end the shell, so it is tried in a subshell first.
    '( : <&0 ) && [ ! -t 0 ] || exit 0',
    'exec 3<&0',
    '{',
    '  token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    // A background job (`/fork`) and a pane with nothing to report with send nothing, but still read their stream to the end below.
    '  if [ -z "${CLAUDE_JOB_DIR:-}" ] && [ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1; then',
    // The first key goes to a line of its own (a backslash and a real newline: `sed` has no portable `\n` in a replacement).
    `    id=$(dd bs=${STDIN_WINDOW_BYTES} count=1 | LC_ALL=C sed 's/"session_id":"/\\\n&/' | LC_ALL=C sed -n '/^"session_id":"/{s/^"session_id":"\\([A-Za-z0-9-]*\\)".*$/\\1/p;q;}')`,
    // The report is its own background job: the drain below never waits for `curl`.
    `    [ -z "$id" ] || { printf '${CONVERSATION_CONFIG}\\n' "$home" "$token" "$id" | curl --disable -K - ; } &`,
    '  fi',
    '  cat >/dev/null',
    '} <&3 3<&- &',
    'exit 0',
  ].join('\n');

/** The route Claude's `PermissionRequest` hook asks, and the one word it answers on yes (the Warden's `PERMISSION_ALLOW`). */
const PERMISSION_URL = 'http://localhost/v1/warden/permission-request';
const PERMISSION_YES = 'allow';
/** What Claude reads on yes: its own `PermissionRequest` answer. Never deny, never changed input, never a standing rule. */
const CLAUDE_ALLOW = '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';

/**
 * THE PERMISSION QUESTION (`PermissionRequest`, matcher `Bash`): the one hook that ANSWERS. Claude runs it only when it is about to ask a
 * person about a shell call, with the whole call as JSON on stdin; this command hands that JSON to the daemon and prints Claude's
 * `allow` only if the daemon answers the word `allow`. Any other end (no credential, no `curl`, daemon away or slow, an error, any other
 * answer) prints NOTHING and exits 0: Claude asks its person as it always did.
 *
 * - The JSON goes to the daemon on `curl`'s standard input (`--data-binary @-`), never as an argument: a process list would show a
 *   secret in a command. The `curl` options, with the credential, are read from a here-document on descriptor 3 (`/dev/fd/3`), so the
 *   credential is on no command line either.
 * - It waits, but for 2 s at most (`max-time`), and the hook entry carries its own `timeout` of 3 s (Claude's own is 600): a daemon
 *   that does not answer costs a few seconds, never a hung ferret.
 * - `fail`: an error status prints no body. A background job (`CLAUDE_JOB_DIR`) asks nobody.
 */
export const claudePermissionCommand = (): string =>
  [
    NOT_A_BACKGROUND_JOB,
    'token="${FY_SESSION_TOKEN:-}"; home="${FY_HOME:-}"',
    '[ -n "$token" ] && [ -n "$home" ] && command -v curl >/dev/null 2>&1 || exit 0',
    'out=$(curl --disable -K /dev/fd/3 --data-binary @- 3<<EOF 2>/dev/null',
    'unix-socket = "$home/run/fyd.sock"',
    `url = "${PERMISSION_URL}"`,
    'request = "POST"',
    'header = "Authorization: Bearer $token"',
    'header = "Content-Type: application/json"',
    'connect-timeout = 1',
    'max-time = 2',
    'silent',
    'fail',
    'EOF',
    ') || exit 0',
    `[ "$out" = '${PERMISSION_YES}' ] && printf '%s' '${CLAUDE_ALLOW}'`,
    'exit 0',
  ].join('\n');

/** How long Claude lets the permission hook run, in seconds (its default is 600). */
export const CLAUDE_PERMISSION_TIMEOUT_SECONDS = 3;

const hook = (kind: FerretSignalKind) => ({ type: 'command', command: claudeSignalCommand(kind) }) as const;
const conversationHook = () => ({ type: 'command', command: claudeConversationCommand() }) as const;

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
  // Every source (startup, resume, clear, compact) tells which conversation Claude is in; the `compact` group is the report above.
  SessionStart: [{ matcher: 'compact', hooks: [hook('compaction-done')] }, { hooks: [conversationHook()] }],
  UserPromptSubmit: [{ hooks: [conversationHook()] }],
} as const;

/**
 * The one hook that ANSWERS (see {@link claudePermissionCommand}): a plain read Claude is about to ask about runs without the question.
 * Only in a launch that can be asked at all (not bypass mode): a `PermissionRequest` hook, like a Bash deny or ask rule, silently voids the
 * dangerous-rm waivers of a bypass ferret (`rmWaiverApplies`), and a bypass ferret is never asked anyway.
 */
export const CLAUDE_PERMISSION_HOOKS = {
  PermissionRequest: [
    {
      matcher: 'Bash',
      hooks: [{ type: 'command', command: claudePermissionCommand(), timeout: CLAUDE_PERMISSION_TIMEOUT_SECONDS }],
    },
  ],
} as const;

/** What a launch's hooks are: a list of matcher groups per Claude event. */
type Hooks = Readonly<Record<string, readonly unknown[]>>;

/**
 * The compaction print hooks and the report hooks together, event by event: a shared event (`PreCompact`,
 * `SessionStart`) keeps the print group first and adds the report group after it, so the order of the text a ferret reads is unchanged.
 */
export function withSignalHooks<Printed extends Hooks>(printed: Printed, askable = false): Hooks {
  const added: Hooks = askable ? { ...CLAUDE_SIGNAL_HOOKS, ...CLAUDE_PERMISSION_HOOKS } : CLAUDE_SIGNAL_HOOKS;
  const events = new Set([...Object.keys(printed), ...Object.keys(added)]);
  return Object.fromEntries([...events].map(event => [event, [...(printed[event] ?? []), ...(added[event] ?? [])]]));
}
