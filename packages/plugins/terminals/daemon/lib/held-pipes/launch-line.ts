import { createHash } from 'node:crypto';
import type { HeldPipeLimits } from '../../../contract/held-pipes.ts';

/** Entries made only inside a newly created private generation folder. There is no `err.log`: the agent's error output is not kept. */
export const HELD_FILES = {
  input: 'in',
  output: 'out.jsonl',
  pid: 'pid',
  exit: 'exit',
  start: 'start',
  identity: 'identity',
  /** The protocol number (contract/held-pipes.ts), written by the daemon before the agent starts. */
  format: 'format',
  /** The script the pane runs; the script deletes it as its first act, and the daemon removes it after a refused start. */
  run: 'run',
  /** Touched by an attached daemon; its age is the holder's "no daemon" clock. */
  seen: 'seen',
  /** Why the holder ended its own agent (`too-much-unread` or `nobody-came`); written before `exit`. */
  ended: 'ended',
  /** How many bytes from the start of `out.jsonl` the daemon has given back to the disk, written BEFORE the hole. */
  erased: 'erased',
  /** The launch's try at punching a hole. */
  probe: 'probe',
} as const;
/** Files the holder and the daemon write through a `.tmp` name and rename. */
export const HELD_TEMP_FILES = ['exit.tmp', 'identity.tmp', 'ended.tmp', 'erased.tmp'] as const;
export const PIPE_REFUSED_STATUS = 70;
const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/u;
export function shellWord(word: string): string {
  if (word.includes('\0')) throw new Error('a shell word cannot hold a NUL');
  if (word !== '' && PLAIN.test(word)) return word;
  return `'${word.replaceAll("'", `'"'"'`)}'`;
}

/** The programs the script runs by their own path, found by the daemon: the pane's PATH is the ferret's, which may hold none of them. */
export const HELD_TOOLS = ['sh', 'setsid', 'sleep', 'du', 'stat', 'mv', 'rm'] as const;
export type HeldTool = (typeof HELD_TOOLS)[number];
export type HeldTools = Readonly<Record<HeldTool, string>>;

/**
 * The agent's own shell, a new process of the pane's shell. It records its start mark BEFORE it becomes the agent, leaves the pane's
 * process group and session (setsid: its pid stays the agent's, because a background job of a non-interactive shell does not lead a
 * group, so setsid does not fork), and drops the two names tmux put in the pane so the agent does not think it runs inside tmux.
 * It runs INSIDE the generation folder, so no word here names that folder.
 */
function childScript(tools: HeldTools): string {
  return [
    'WORK=$1',
    'shift',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
    'START=$(read -r STAT <"/proc/$$/stat" || exit 70; REST=${STAT##*) }; set -- $REST; shift 19; printf "%s" "$1")',
    '[ -n "$START" ] || exit 70',
    'printf "%s\\n" "$START" >./start',
    'printf "%s\\n" "$$" >./pid',
    // tmux names itself to the pane (TMUX, TMUX_PANE, TERM_PROGRAM, TERM_PROGRAM_VERSION), and `cd` exports the folder just left as OLDPWD:
    // the agent gets none of them.
    'unset TMUX TMUX_PANE TERM_PROGRAM TERM_PROGRAM_VERSION',
    'cd -- "$WORK" || exit 71',
    'unset OLDPWD',
    'exec "$@"',
  ].join('; ');
}

/**
 * The holder's stop. The agent leads its own group, so a stop proves the LEADER (pid, start mark, parent) and signals the GROUP in the
 * same step: TERM, grace, prove again, KILL. A leader that is gone is never followed by a signal to the group number; what is left of
 * the group belongs to the ferret's slice. The watcher's HUP, the pane's HUP and a TERM all land here.
 */
function stopBlock(tools: HeldTools): string {
  return [
    // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
    'prove_child() { RECORDED=; read -r RECORDED 2>/dev/null <./start || :; [ -z "$RECORDED" ] || EXPECTED=$RECORDED; ACTUAL=$(read -r STAT 2>/dev/null <"/proc/$CHILD/stat" || exit 1; REST=${STAT##*) }; set -- $REST; [ "$2" = "$$" ] || exit 1; case "$1" in Z|X|x) exit 1;; esac; shift 19; printf "%s" "$1"); [ -n "$ACTUAL" ] || return 1; [ -n "$EXPECTED" ] || EXPECTED=$ACTUAL; [ "$ACTUAL" = "$EXPECTED" ]; }',
    `write_atomic() { printf '%s\\n' "$2" >"$1.tmp" && ${shellWord(tools.mv)} "$1.tmp" "$1"; }`,
    'write_exit() { write_atomic ./exit "$STATUS"; }',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's last background pid closes the fork/assignment trap window.
    `end_child() { CHILD=\${CHILD:-$!}; [ -n "$CHILD" ] || return 0; EXPECTED=; TERM_SENT=0; LEFT=$GRACE; while :; do if prove_child && [ "$TERM_SENT" -eq 0 ]; then kill -s TERM -- "-$CHILD" 2>/dev/null || kill -s TERM "$CHILD" 2>/dev/null; TERM_SENT=1; fi; [ "$LEFT" -gt 0 ] || break; prove_child || break; ${shellWord(tools.sleep)} 0.05; LEFT=$((LEFT - 1)); done; if prove_child; then kill -s KILL -- "-$CHILD" 2>/dev/null || kill -s KILL "$CHILD" 2>/dev/null; fi; wait "$CHILD"; S=$?; [ -n "$STATUS" ] || STATUS=$S; }`,
    'end_watcher() { [ -z "$WATCHER" ] || { kill -s TERM "$WATCHER" 2>/dev/null; wait "$WATCHER" 2>/dev/null; WATCHER=; }; }',
    'stop_child() { trap "" HUP TERM; end_watcher; end_child; write_exit; exit 0; }',
    'CHILD=',
    'WATCHER=',
    'STATUS=',
    'trap stop_child HUP TERM',
  ].join('; ');
}

/**
 * The ONE watcher beside the blocked holder (a subshell, with its own sleep): every `watcherEveryMs` it looks at the two limits the
 * holder keeps without any daemon. When one is reached it writes the reason, then HUPs its parent (after proving the holder is still
 * its parent) and the holder's trap ends the agent as always. The holder ends it (TERM, which also ends its sleep) when the agent ends.
 *
 * It counts its OWN LOOKS and never reads a clock: a computer that slept for a day, or a clock that jumps, changes nothing. "Nobody
 * came" is `seen` unchanged for N looks AND `out.jsonl` unchanged for M looks (N = nobodyAfterMs / watcherEveryMs, M = quietAfterMs /
 * watcherEveryMs); any change of either file (its full modification time, its size) sets that counter back to 0.
 */
function watcherBlock(tools: HeldTools, limits: HeldPipeLimits): string {
  const seconds = (ms: number): number => Math.max(1, Math.ceil(ms / 1000));
  const every = seconds(limits.watcherEveryMs);
  const looks = (ms: number): number => Math.max(1, Math.ceil(seconds(ms) / every));
  return [
    `MAXKB=${Math.floor(limits.maxUnreadDiskBytes / 1024)}`,
    `NOBODY=${looks(limits.nobodyAfterMs)}`,
    `QUIET=${looks(limits.quietAfterMs)}`,
    `EVERY=${every}`,
    'HOLDER=$$',
    [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
      `mark() { ${shellWord(tools.stat)} -c "%y %s" "$1" 2>/dev/null || echo none; }; `,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
      `watch() { trap 'kill "$SL" 2>/dev/null; exit 0' TERM; SEEN=$(mark ./seen); OUT=$(mark ./out.jsonl); NOSEEN=0; NOOUT=0; while :; do ${shellWord(tools.sleep)} "$EVERY" & SL=$!; wait "$SL"; read -r STAT 2>/dev/null </proc/self/stat || exit 0; REST=\${STAT##*) }; set -- $REST; [ "$2" = "$HOLDER" ] || exit 0; REASON=; set -- $(${shellWord(tools.du)} -k ./out.jsonl 2>/dev/null); if [ "\${1:-0}" -gt "$MAXKB" ] 2>/dev/null; then REASON=too-much-unread; else NOW=$(mark ./seen); if [ "$NOW" = "$SEEN" ]; then NOSEEN=$((NOSEEN + 1)); else SEEN=$NOW; NOSEEN=0; fi; NOW=$(mark ./out.jsonl); if [ "$NOW" = "$OUT" ]; then NOOUT=$((NOOUT + 1)); else OUT=$NOW; NOOUT=0; fi; if [ "$NOSEEN" -ge "$NOBODY" ] && [ "$NOOUT" -ge "$QUIET" ]; then REASON=nobody-came; fi; fi; [ -z "$REASON" ] || { write_atomic ./ended "$REASON"; kill -s HUP "$HOLDER"; exit 0; }; done; }`,
    ].join(''),
  ].join('; ');
}

export interface RunScriptInput {
  readonly generation: string;
  /** The agent's working folder. */
  readonly work: string;
  readonly argv: readonly string[];
  readonly tools: HeldTools;
  readonly limits: HeldPipeLimits;
}

/**
 * The whole holder as ONE brace group, written to the file `run` in the generation's folder and started as `sh ./run` inside it.
 * A shell reads a script piece by piece while it runs it (see codex `lib/app-server/launch.ts`); a group is parsed whole before its
 * first command runs, so the first command can delete the file and nothing is read from the disk afterwards. No command line and no
 * variable the agent sees names the folder: everything is relative to the folder the pane starts in.
 * `sh` stays the pane's process (tmux kills a pane whose pty has no open slave: spike S1); only the agent redirects all stdio, and its
 * error output goes nowhere (it can hold a token).
 */
export function runScript(input: RunScriptInput): string {
  const { argv, tools, limits } = input;
  if (argv.length === 0) throw new Error('a held child needs a command');
  return [
    '{',
    `${shellWord(tools.rm)} -f ./run`,
    'umask 077',
    `GRACE=${Math.ceil(limits.stopGraceMs / 50)}`,
    stopBlock(tools),
    watcherBlock(tools, limits),
    `[ -p ./in ] && [ ! -L ./in ] || exit ${PIPE_REFUSED_STATUS}`,
    `printf '%s %s\\n' ${shellWord(input.generation)} "$TMUX_PANE" >./identity.tmp && ${shellWord(tools.mv)} ./identity.tmp ./identity`,
    'exec 3<>./in',
    `${shellWord(tools.setsid)} ${shellWord(tools.sh)} -c ${shellWord(childScript(tools))} held-child ${shellWord(input.work)} ${argv.map(shellWord).join(' ')} <&3 3<&- >>./out.jsonl 2>/dev/null & CHILD=$!`,
    '( watch ) & WATCHER=$!',
    'wait "$CHILD"',
    'STATUS=$?',
    'end_watcher',
    'CHILD=',
    'trap - HUP TERM',
    'write_exit',
    '}',
    '',
  ].join('\n');
}

/** Hash the entire, case-sensitive id; names never truncate or prefix-match. */
export function heldSessionName(ferret: string): string {
  return `held-${createHash('sha256').update(ferret).digest('hex')}`;
}
