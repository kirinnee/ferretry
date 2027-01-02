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
 * - `UserPromptSubmit` also asks for task context; `PreToolUse` on `Bash` asks before a recognised hand-over. Their
 *   shared command lives in the Ferrets contract (`taskAskCommand`); only an event word leaves the hook.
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

import {
  OWN_KILL_ENV,
  OWN_KILL_LOOK_ENV,
  taskAskCommand,
  type FerretSignalKind,
} from '@ferretry/core-ferrets/contract';
import { CLAUDE_PROJECT_TOOLS_HOOKS } from './project-tools-hook.ts';
import { ownPartScript } from './start-file.ts';
import { turnDoneCommand } from './turn-done-hook.ts';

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
/** The `Stop` report's config when it also carries the background word (`turn-done-hook.ts`). */
const TURN_DONE_CONFIG = configOf('{\\\\"kind\\\\":\\\\"turn-done\\\\",\\\\"background\\\\":\\\\"%s\\\\"}');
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

/**
 * THE CALL RECORD HOOK: a hook on the Bash tool that does NOTHING, only so that Claude writes the call into its own file at once.
 *
 * WHY. The Warden's Yes needs the call in Claude's own file (`transcriptCommandPrompt`). A real Claude 2.1.353 keeps a shell call OUT
 * of that file while its question stands (seen with a real model: no Bash call for 101 s), so every plain read was left standing. With a
 * hook on the tool, the same Claude writes the call into its file about 0.2 s after the message ended (measured on 2.1.353, two of two
 * questions answered by today's Warden, `rm -rf` refused one of one; without the hook, three of three left standing). This rests on
 * BEHAVIOUR OF CLAUDE THAT IS NOT PROMISED: if a version stops doing it, the question stands as it always did (the safe side), and the
 * walk with the real program, repeated for every new Claude version, turns red.
 *
 * WHAT THE HOOK IS. It answers NOTHING, always: no output, exit 0, also when it breaks. It decides nothing, so it can never answer or
 * silence a question, and it is no right and no route. It reads no input, writes no file, speaks to no daemon and leaves NOTHING running
 * beside a ferret: the command is one `exit 0`. It has its own short limit, and stands BESIDE a
 * person's own hooks for the same event, never in place of them.
 */
export const CLAUDE_CALL_RECORD_EVENT = 'PreToolUse';
export const CLAUDE_CALL_RECORD_TIMEOUT_SECONDS = 2;
export const claudeCallRecordCommand = (): string => 'exit 0';

/** The `Stop` hook's command: `turn-done`, plus what Claude's own lists say about work in the background. */
export const claudeTurnDoneCommand = (): string => turnDoneCommand({ plain: CONFIG, withBackground: TURN_DONE_CONFIG });

const hook = (kind: FerretSignalKind) => ({ type: 'command', command: claudeSignalCommand(kind) }) as const;
const conversationHook = () => ({ type: 'command', command: claudeConversationCommand() }) as const;

/**
 * Ferretry's own pkill and killall in Claude's own shell (docs/ferret-limits.md, "pkill and killall"): a SessionStart hook that
 * writes its part into the environment file Claude names (`CLAUDE_ENV_FILE`, a file of this session's own), always ONE copy of it
 * (`start-file.ts`):
 * - two shell FUNCTIONS that call our files by absolute path. They are read after the snapshot Claude took, so they also replace
 *   Claude's own pkill guard function. Written as `function pkill { …; }`, never `pkill() {`: an alias of the person's makes the
 *   second form a parse error in zsh and bash;
 * - two small functions. `_fy_own_front` puts our folder FIRST on `PATH` when it is not first, remembering what `PATH` was and what
 *   it made of it; it is called once, and under zsh added LAST to `chpwd_functions`. `_fy_own_back` is added FIRST: when `PATH` is still
 *   exactly what `_fy_own_front` made, it gives the old one back, so a person's helper looks at the `PATH` it would see without us (it
 *   never touches a `PATH` that anyone changed since). Each is there once, however often the file is read. A function is not
 *   inherited by a new shell, so a `bash -c`, a script or a task runner below would otherwise find the person's own `procps` first.
 *
 * THE ORDER IS A FACT ABOUT CLAUDE, not something we arrange: Claude 2.1.353 writes one file per start hook and reads them in
 * order, the person's own settings hooks BEFORE the ones of `--settings` (measured 20 of 20 starts, also with a slow hook of the
 * person's, and on resume). So at the start ours runs after a person's direnv helper; at a `cd` (zsh) our `_fy_own_back` runs before
 * the person's functions and `_fy_own_front` after them. Both stand back when the `cd` comes from INSIDE another chpwd function (a name
 * in `funcstack` is in `chpwd_functions`: a helper that runs `cd` in a subshell to ask direnv would otherwise see our `PATH` there and
 * cache it); a ferret's own `cd`, also in `( cd )`, `$( cd )` and a function of its own, is acted on. So the helper looks at the
 * `PATH` it would see without us and reloads exactly as often as without us (counted, also leaving a project for a folder with no
 * `.envrc` and back). A helper that adds itself to `chpwd_functions` AFTER this file was read comes after `_fy_own_front`; then it sees our `PATH` and may reload more often. If ours
 * ever came first, only a `cd` into another direnv project falls back to what it was before; nothing breaks.
 * Where `zsh/parameter` cannot load (a zsh unpacked and not installed) the stand-back sign is missing and one `cd` row costs more reloads: only slower.
 *
 * The hook prints nothing, never fails a start, does nothing without `CLAUDE_ENV_FILE` and the folder our launch part named
 * ({@link OWN_KILL_ENV}), quotes the folder for a path with a space or a quote, and writes nothing but that one file. A folder
 * that is gone leaves `PATH` as it is. `PATH` after it holds our folder and exactly what was there, in the same order, none lost
 * and none twice. It sets no variable but those with our `_fy_` prefix.
 */
const FRONT_FUNCTION = [
  ': "${_fy_own_was=}" "${_fy_own_set=}"',
  '_fy_own_inner() {',
  '  local _fy_n IFS=" "',
  '  [ -n "${ZSH_VERSION-}" ] || return 1',
  '  zmodload zsh/parameter 2>/dev/null || return 1',
  '  for _fy_n in "${funcstack[@]-}"; do',
  '    [ -n "$_fy_n" ] || continue',
  '    case $_fy_n in _fy_own_*) continue ;; esac',
  '    case " ${chpwd_functions[*]-} " in *" $_fy_n "*) return 0 ;; esac',
  '  done',
  '  return 1',
  '}',
  '_fy_own_front() {',
  '  local _fy_p',
  '  _fy_own_inner && return 0',
  '  [ -d "$_fy_own_dir" ] || return 0',
  '  case $PATH in "$_fy_own_dir"|"$_fy_own_dir":*) return 0 ;; esac',
  '  _fy_p=":$PATH:"',
  '  _fy_p=${_fy_p//":$_fy_own_dir:"/:}',
  '  _fy_p=${_fy_p//":$_fy_own_dir:"/:}',
  '  _fy_p=${_fy_p#:}',
  '  _fy_p=${_fy_p%:}',
  '  _fy_own_was=$PATH',
  '  PATH=$_fy_own_dir${_fy_p:+:$_fy_p}',
  '  export PATH',
  '  _fy_own_set=$PATH',
  '}',
  '_fy_own_back() {',
  '  _fy_own_inner && return 0',
  '  [ -n "$_fy_own_set" ] && [ "$PATH" = "$_fy_own_set" ] && PATH=$_fy_own_was',
  '  return 0',
  '}',
  '_fy_own_front',
  `if [ -n "\${ZSH_VERSION-}" ]; then eval 'typeset -ga chpwd_functions; if (( \${+chpwd_functions} )); then chpwd_functions=(_fy_own_back "\${(@)\${(@)chpwd_functions[@]:#_fy_own_back}:#_fy_own_front}" _fy_own_front); else chpwd_functions=(_fy_own_back _fy_own_front); fi'; fi`,
];
/**
 * A ferret's PLAIN `kill` (docs/ferret-limits.md, "kill"): one function that stays IN the shell, because job words (`%1`) live only
 * there. It asks a small `sh` program of ours (`kill-look`, in a folder of its own, never the `PATH` one) which of the NUMBERS of the
 * line carry the system, and runs the shell's own `builtin kill` on the rest, the words and their order unchanged. Written as
 * `function kill { …; }`, never `kill() {` (an alias of the person's makes the second form a parse error), and made of arrays that
 * work in zsh and in bash 3.2 and later, also with `set -u` and `set -e`.
 *
 * THE SIGNAL PLACE comes first: a first word `-X` (not `--`), or `-s X` / `-n X` (two words), then one optional `--`; what follows are
 * operands. Only a signal 0 or `-l` / `-L` IN THE SIGNAL PLACE skips the look; an operand 0 is no reason to skip. A line with no
 * number (job words only) goes straight to the builtin and spawns nothing. ONE call of the program for all the numbers of a line,
 * limited to 3 seconds where `timeout` exists: when the look fails, is missing or is slower, the real kill runs and ONE line says
 * the look could not be made. Refused operands are left out of the line; what stays runs, and the program's one sentence says whose
 * the others are and the way; the exit status is then 1. Nothing refused: the builtin's own words and exit status, nothing printed.
 */
const KILL_FUNCTION = [
  'function kill {',
  '  [ $# -gt 0 ] || { builtin kill; return $?; }',
  '  local _fy_o _fy_l _fy_m _fy_r _fy_g _fy_b _fy_ok _fy_i',
  '  local -a _fy_all _fy_sig _fy_num _fy_keep _fy_to',
  '  _fy_all=("$@"); _fy_sig=(); _fy_num=(); _fy_keep=(); _fy_to=()',
  '  case $1 in',
  '    -l|-L|-0|-s0|-n0) builtin kill "$@"; return $? ;;',
  '    -s|-n)',
  '      case ${2-} in 0|00|"") builtin kill "$@"; return $? ;; esac',
  '      _fy_sig=("$1" "$2"); shift 2 ;;',
  '    --) ;;',
  '    -?*) _fy_sig=("$1"); shift ;;',
  '  esac',
  // A typed -- or lone - after the signal is dropped here, and so is any other one among the operands, and exactly ONE -- is added
  // when something is sent: zsh drops one dash after the signal and reads any later one as the number 0, the shell's own group.
  '  if [ "${1-}" = -- ] || [ "${1-}" = - ]; then shift; fi',
  // EVERY word that holds a digit and is no job word goes to the program, which reads it as bash does (blanks round it, a plus or
  // zeros in front) and answers with the word as written: bash's kill takes "   1181" from `$(ps -o ppid= -p …)`.
  '  for _fy_o in "$@"; do',
  '    case $_fy_o in %*) ;; *[0-9]*) _fy_num+=("$_fy_o") ;; esac',
  '  done',
  '  [ ${#_fy_num[@]} -gt 0 ] || { builtin kill "${_fy_all[@]}"; return $?; }',
  '  _fy_b="$_fy_own_look/kill-look"',
  '  command -v timeout >/dev/null 2>&1 && _fy_to=(timeout 3)',
  '  _fy_ok=; _fy_g="|"; _fy_m=',
  '  if _fy_r=$(${_fy_to[@]+"${_fy_to[@]}"} /bin/sh "$_fy_b" "${_fy_num[@]}" 2>/dev/null); then',
  '    while IFS= read -r _fy_l; do',
  '      case $_fy_l in',
  '        "R "*) _fy_g="$_fy_g${_fy_l#R }|" ;;',
  '        "M "*) _fy_m=${_fy_l#M } ;;',
  '      esac',
  '    done <<< "$_fy_r"',
  // An answer that was read in part (a here-string the shell could not make) is no answer: it says "could not look".
  '    if [ -z "$_fy_r" ] || [ -n "$_fy_m" ]; then _fy_ok=1; fi',
  '  fi',
  '  if [ -z "$_fy_ok" ]; then',
  '    printf "kill: could not look at what is protected; running the real kill\\n" >&2',
  '    builtin kill "${_fy_all[@]}"; return $?',
  '  fi',
  '  [ "$_fy_g" != "|" ] || { builtin kill "${_fy_all[@]}"; return $?; }',
  // The program names a refused word by its PLACE among the words it was given ("R 3"), never by its text: a word may hold a line
  // break or a carriage return in front (bash reads it as a number all the same) and a text could not be found again.
  '  _fy_i=0',
  '  for _fy_o in "$@"; do',
  '    case $_fy_o in',
  '      --|-) ;;',
  '      %*) _fy_keep+=("$_fy_o") ;;',
  '      *[0-9]*) _fy_i=$((_fy_i+1)); case $_fy_g in *"|$_fy_i|"*) ;; *) _fy_keep+=("$_fy_o") ;; esac ;;',
  '      *) _fy_keep+=("$_fy_o") ;;',
  '    esac',
  '  done',
  '  if [ ${#_fy_keep[@]} -gt 0 ]; then',
  // The words that stay may no longer begin as they did: the signal place is always named (TERM, as the line would have sent)
  // and always closed by --, so a word left first, or a later -9, can never become the signal.
  '    [ ${#_fy_sig[@]} -gt 0 ] || _fy_sig=(-TERM)',
  '    builtin kill "${_fy_sig[@]}" -- "${_fy_keep[@]}" || :',
  '  fi',
  '  printf "%s\\n" "$_fy_m" >&2',
  '  return 1',
  '}',
];
/** The end word of the heredoc that carries {@link KILL_FUNCTION} inside the hook text. */
const KILL_END = 'FY_OWN_KILL_FN';
/** The end word of the heredoc that carries {@link FRONT_FUNCTION} inside the hook text. */
const FRONT_END = 'FY_OWN_KILL_END';
export const claudeOwnKillCommand = (): string =>
  [
    `( [ -n "$CLAUDE_ENV_FILE" ] && d="$${OWN_KILL_ENV}" && [ -n "$d" ] || exit 0`,
    'case $d in /*) ;; *) exit 0 ;; esac',
    'case $d in *[![:print:]]*) exit 0 ;; esac',
    `e=$(printf '%s' "$d" | sed "s/'/'\\\\\\\\''/g")`,
    `Q="'"`,
    // The look's folder is optional: a part that could not write the program leaves the variable out, and no `kill` is written.
    `k="$${OWN_KILL_LOOK_ENV}"; case $k in /*) ;; *) k= ;; esac; case $k in *[![:print:]]*) k= ;; esac; [ -r /proc/self/stat ] || k=`,
    `l=$(printf '%s' "$k" | sed "s/'/'\\\\\\\\''/g")`,
    ...ownPartScript('own-kill', [
      `printf 'function pkill { %s%s/pkill%s "$@"; }\\n' "$Q" "$e" "$Q"; printf 'function killall { %s%s/killall%s "$@"; }\\n' "$Q" "$e" "$Q"; printf '_fy_own_dir=%s%s%s\\n' "$Q" "$e" "$Q"; cat <<'${FRONT_END}'`,
      ...FRONT_FUNCTION,
      FRONT_END,
      // The plain `kill`: only where the look's folder was named and `/proc` can be read (there is nothing to look at elsewhere).
      `[ -z "$k" ] || { printf '_fy_own_look=%s%s%s\\n' "$Q" "$l" "$Q"; cat <<'${KILL_END}'`,
      ...KILL_FUNCTION,
      KILL_END,
      '}',
    ]),
    ') 2>/dev/null; exit 0',
  ].join('\n');

/** The matcher a `Notification` hook takes: Claude's own `notification_type`. */
export const CLAUDE_PERMISSION_MATCHER = 'permission_prompt';
export const CLAUDE_IDLE_MATCHER = 'idle_prompt';

/** The report hooks of one launch, by Claude event. `PreCompact` and `SessionStart` are merged with the print hooks by the fixed layer. */
export const CLAUDE_SIGNAL_HOOKS = {
  Stop: [{ hooks: [{ type: 'command', command: claudeTurnDoneCommand() }] }],
  Notification: [
    { matcher: CLAUDE_PERMISSION_MATCHER, hooks: [hook('waiting-permission')] },
    { matcher: CLAUDE_IDLE_MATCHER, hooks: [hook('waiting-idle')] },
  ],
  PreCompact: [{ hooks: [hook('compaction-start')] }],
  // Every source (startup, resume, clear, compact) tells which conversation Claude is in; the `compact` group is the report above.
  // The last group (every source) puts Ferretry's own pkill and killall in Claude's shell: see {@link claudeOwnKillCommand}.
  SessionStart: [
    { matcher: 'compact', hooks: [hook('compaction-done')] },
    { hooks: [conversationHook()] },
    { hooks: [{ type: 'command', command: claudeOwnKillCommand() }] },
  ],
  UserPromptSubmit: [{ hooks: [conversationHook(), { type: 'command', command: taskAskCommand('prompt') }] }],
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: taskAskCommand('hand-over') }] }],
} as const;

/**
 * The one hook that does nothing (see {@link claudeCallRecordCommand}), on the Bash tool only. Only in a launch that can be asked at all
 * (not bypass mode). The independent task look remains in every launch.
 */
const CLAUDE_CALL_RECORD_HOOKS = {
  [CLAUDE_CALL_RECORD_EVENT]: [
    {
      matcher: 'Bash',
      hooks: [{ type: 'command', command: claudeCallRecordCommand(), timeout: CLAUDE_CALL_RECORD_TIMEOUT_SECONDS }],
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
  const recorded = askable ? CLAUDE_CALL_RECORD_HOOKS.PreToolUse : [];
  // A project's own tools: only in a launch where nothing asks (`project-tools-hook.ts`), after our own `pkill` part.
  const tools: Hooks = askable ? {} : CLAUDE_PROJECT_TOOLS_HOOKS;
  const added: Hooks = {
    ...CLAUDE_SIGNAL_HOOKS,
    SessionStart: [...CLAUDE_SIGNAL_HOOKS.SessionStart, ...(tools.SessionStart ?? [])],
    PreToolUse: [...recorded, ...CLAUDE_SIGNAL_HOOKS.PreToolUse, ...(tools.PreToolUse ?? [])],
  };
  const events = new Set([...Object.keys(printed), ...Object.keys(added)]);
  return Object.fromEntries([...events].map(event => [event, [...(printed[event] ?? []), ...(added[event] ?? [])]]));
}
