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
  /** Touched by an attached daemon; the holder's watcher counts its own looks at it unchanged ("no daemon came"). */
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
type HeldTool = (typeof HELD_TOOLS)[number];
export type HeldTools = Readonly<Record<HeldTool, string>>;

/**
 * NAMES. The pane's shell holds the FERRET's environment, and a shell that assigns a name already in its environment exports the new
 * value again: a ferret that has WORK, STATUS or GRACE set would hand its agent OUR value. So no name of this script is bare: the
 * holder's names all carry `__fy_held_` (see `fixed`), and the agent's own shell assigns nothing at all (positional parameters only;
 * what it computes lives in subshells).
 */
const OWN_NAMES = [
  'RECORDED',
  'EXPECTED',
  'ACTUAL',
  'STAT',
  'REST',
  'CHILD',
  'WATCHER',
  'STATUS',
  'GRACE',
  'TERM_SENT',
  'LEFT',
  'CODE',
  'MAXKB',
  'NOBODY',
  'QUIET',
  'EVERY',
  'HOLDER',
  'SL',
  'SEEN',
  'OUT',
  'NOSEEN',
  'NOOUT',
  'NOW',
  'REASON',
  'OLDMASK',
];
const OWN_PATTERN = new RegExp(`\\b(${OWN_NAMES.join('|')})\\b`, 'gu');
/** Our fixed script text, with every name of ours prefixed and each `@@tool@@` filled by the tool's own path. Never given a caller's word. */
function fixed(text: string, tools: HeldTools): string {
  return text
    .replace(OWN_PATTERN, name => `__fy_held_${name}`)
    .replace(/@@(\w+)@@/gu, (_, tool: HeldTool) => shellWord(tools[tool]));
}

/**
 * The agent's own shell, a new process of the pane's shell. It records its start mark BEFORE it becomes the agent, leaves the pane's
 * process group and session (setsid: its pid stays the agent's, because a background job of a non-interactive shell does not lead a
 * group, so setsid does not fork), and drops the names tmux put in the pane so the agent does not think it runs inside tmux. It runs
 * INSIDE the generation folder, so no word here names that folder. It ASSIGNS NOTHING (see above): $1 is the agent's working folder,
 * $2 the mask the pane's shell had before the holder tightened it, which the agent gets back just before it runs (every file it makes
 * in a person's project has the mode it always had), and the rest is the agent.
 */
const CHILD_SCRIPT = [
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
  '( read -r STAT <"/proc/$$/stat" || exit 70; REST=${STAT##*) }; set -- $REST; shift 19; [ -n "$1" ] || exit 70; printf "%s\\n" "$1" ) >./start || exit 70',
  'printf "%s\\n" "$$" >./pid',
  // tmux names itself to the pane (TMUX, TMUX_PANE, TERM_PROGRAM, TERM_PROGRAM_VERSION), and `cd` exports the folder just left as OLDPWD:
  // the agent gets none of them.
  'unset TMUX TMUX_PANE TERM_PROGRAM TERM_PROGRAM_VERSION',
  'cd -- "$1" || exit 71',
  'umask "$2"',
  'unset OLDPWD',
  'shift 2',
  'exec "$@"',
].join('; ');

/**
 * The holder's stop. The agent leads its own group, so a stop proves the LEADER (pid, start mark, parent) and signals the GROUP in the
 * same step: TERM, grace, prove again, KILL. A leader that is gone is never followed by a signal to the group number; what is left of
 * the group belongs to the ferret's slice. The watcher's HUP, the pane's HUP and a TERM all land here. The watcher is proved too (it
 * is still this shell's own child) before it gets its TERM: a number that was freed hours ago belongs to somebody else.
 */
const STOP_BLOCK = [
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
  'prove_child() { RECORDED=; read -r RECORDED 2>/dev/null <./start || :; [ -z "$RECORDED" ] || EXPECTED=$RECORDED; ACTUAL=$(read -r STAT 2>/dev/null <"/proc/$CHILD/stat" || exit 1; REST=${STAT##*) }; set -- $REST; [ "$2" = "$$" ] || exit 1; case "$1" in Z|X|x) exit 1;; esac; shift 19; printf "%s" "$1"); [ -n "$ACTUAL" ] || return 1; [ -n "$EXPECTED" ] || EXPECTED=$ACTUAL; [ "$ACTUAL" = "$EXPECTED" ]; }',
  `write_atomic() { printf '%s\\n' "$2" >"$1.tmp" && @@mv@@ "$1.tmp" "$1"; }`,
  'write_exit() { write_atomic ./exit "$STATUS"; }',
  // The shell's last background pid closes the fork/assignment trap window; a status known already is kept.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
  'end_child() { CHILD=${CHILD:-$!}; [ -n "$CHILD" ] || return 0; EXPECTED=; TERM_SENT=0; LEFT=$GRACE; while :; do if prove_child && [ "$TERM_SENT" -eq 0 ]; then kill -s TERM -- "-$CHILD" 2>/dev/null || kill -s TERM "$CHILD" 2>/dev/null; TERM_SENT=1; fi; [ "$LEFT" -gt 0 ] || break; prove_child || break; @@sleep@@ 0.05; LEFT=$((LEFT - 1)); done; if prove_child; then kill -s KILL -- "-$CHILD" 2>/dev/null || kill -s KILL "$CHILD" 2>/dev/null; fi; wait "$CHILD"; CODE=$?; [ -n "$STATUS" ] || STATUS=$CODE; }',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
  'end_watcher() { [ -z "$WATCHER" ] || { if ( read -r STAT 2>/dev/null <"/proc/$WATCHER/stat" || exit 1; REST=${STAT##*) }; set -- $REST; [ "$2" = "$$" ] ); then kill -s TERM "$WATCHER" 2>/dev/null; fi; wait "$WATCHER" 2>/dev/null; WATCHER=; }; }',
  'stop_child() { trap "" HUP TERM; end_watcher; end_child; write_exit; exit 0; }',
  'CHILD=',
  'WATCHER=',
  'STATUS=',
  'trap stop_child HUP TERM',
].join('; ');

/**
 * The ONE watcher beside the blocked holder (a subshell, with its own sleep): every `watcherEveryMs` it looks at the two limits the
 * holder keeps without any daemon. When one is reached it writes the reason, then HUPs its parent (after proving the holder is still
 * its parent) and the holder's trap ends the agent as always. The HUP is REPEATED at every look, each time after
 * proving again that the holder is still its parent, until the holder's own stop ends the watcher (the stop TERMs the watcher first
 * and ignores any later HUP): a HUP that met the watcher's own exit inside the shell's `wait` was lost once under load, and with it
 * the only chance to end the agent. The holder ends it (TERM, which also ends its sleep) when the agent ends.
 *
 * It counts its OWN LOOKS and never reads a clock: a computer that slept for a day, or a clock that jumps, changes nothing. "Nobody
 * came" is `seen` unchanged for N looks AND `out.jsonl` unchanged for M looks (N = nobodyAfterMs / watcherEveryMs, M = quietAfterMs /
 * watcherEveryMs); any change of either file (its full modification time, its size) sets that counter back to 0.
 */
const WATCHER_BLOCK = [
  'mark() { @@stat@@ -c "%y %s" "$1" 2>/dev/null || echo none; }',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
  'watch() { trap \'kill "$SL" 2>/dev/null; exit 0\' TERM; SEEN=$(mark ./seen); OUT=$(mark ./out.jsonl); NOSEEN=0; NOOUT=0; while :; do @@sleep@@ "$EVERY" & SL=$!; wait "$SL"; read -r STAT 2>/dev/null </proc/self/stat || exit 0; REST=${STAT##*) }; set -- $REST; [ "$2" = "$HOLDER" ] || exit 0; REASON=; set -- $(@@du@@ -k ./out.jsonl 2>/dev/null); if [ "${1:-0}" -gt "$MAXKB" ] 2>/dev/null; then REASON=too-much-unread; else NOW=$(mark ./seen); if [ "$NOW" = "$SEEN" ]; then NOSEEN=$((NOSEEN + 1)); else SEEN=$NOW; NOSEEN=0; fi; NOW=$(mark ./out.jsonl); if [ "$NOW" = "$OUT" ]; then NOOUT=$((NOOUT + 1)); else OUT=$NOW; NOOUT=0; fi; if [ "$NOSEEN" -ge "$NOBODY" ] && [ "$NOOUT" -ge "$QUIET" ]; then REASON=nobody-came; fi; fi; [ -z "$REASON" ] || { write_atomic ./ended "$REASON"; while :; do kill -s HUP "$HOLDER" 2>/dev/null; @@sleep@@ "$EVERY" & SL=$!; wait "$SL"; read -r STAT 2>/dev/null </proc/self/stat || exit 0; REST=${STAT##*) }; set -- $REST; [ "$2" = "$HOLDER" ] || exit 0; done; }; done; }',
].join('; ');

function watcherNumbers(limits: HeldPipeLimits): string {
  const seconds = (ms: number): number => Math.max(1, Math.ceil(ms / 1000));
  const every = seconds(limits.watcherEveryMs);
  const looks = (ms: number): number => Math.max(1, Math.ceil(seconds(ms) / every));
  return [
    `MAXKB=${Math.floor(limits.maxUnreadDiskBytes / 1024)}`,
    `NOBODY=${looks(limits.nobodyAfterMs)}`,
    `QUIET=${looks(limits.quietAfterMs)}`,
    `EVERY=${every}`,
    'HOLDER=$$',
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
 * error output goes nowhere (it can hold a token). The holder tightens the mask to 0600/0700 for its own files and hands the pane's
 * old one back to the agent.
 */
export function runScript(input: RunScriptInput): string {
  const { argv, tools, limits } = input;
  if (argv.length === 0) throw new Error('a held child needs a command');
  const own = (text: string): string => fixed(text, tools);
  return [
    '{',
    own('@@rm@@ -f ./run'),
    own('OLDMASK=$(umask)'),
    'umask 077',
    own(`GRACE=${Math.ceil(limits.stopGraceMs / 50)}`),
    own(STOP_BLOCK),
    own(watcherNumbers(limits)),
    own(WATCHER_BLOCK),
    `[ -p ./in ] && [ ! -L ./in ] || exit ${PIPE_REFUSED_STATUS}`,
    `printf '%s %s\\n' ${shellWord(input.generation)} "$TMUX_PANE" >./identity.tmp && ${shellWord(tools.mv)} ./identity.tmp ./identity`,
    'exec 3<>./in',
    `${own('@@setsid@@ @@sh@@ -c')} ${shellWord(CHILD_SCRIPT)} held-child ${shellWord(input.work)} ${own('"$OLDMASK"')} ${argv.map(shellWord).join(' ')} <&3 3<&- >>./out.jsonl 2>/dev/null & ${own('CHILD=$!')}`,
    own('( watch ) & WATCHER=$!'),
    own('wait "$CHILD"'),
    own('STATUS=$?'),
    'end_watcher',
    own('CHILD='),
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
