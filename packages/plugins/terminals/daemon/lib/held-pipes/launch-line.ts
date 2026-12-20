import { createHash } from 'node:crypto';

/** Entries made only inside a newly created private generation folder. */
export const HELD_FILES = {
  input: 'in',
  output: 'out.jsonl',
  errors: 'err.log',
  pid: 'pid',
  exit: 'exit',
  lock: 'lock',
  start: 'start',
  identity: 'identity',
} as const;
export const PIPE_REFUSED_STATUS = 70;
const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/u;
export function shellWord(word: string): string {
  if (word.includes('\0')) throw new Error('a shell word cannot hold a NUL');
  if (word !== '' && PLAIN.test(word)) return word;
  return `'${word.replaceAll("'", `'"'"'`)}'`;
}

/** The child shell records its OWN start mark before exec. Expanding "$@" preserves argv, including reserved words. */
const CHILD = [
  'DIR=$1',
  'shift',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
  'START=$(read -r STAT <"/proc/$$/stat" || exit 70; REST=${STAT##*) }; set -- $REST; shift 19; printf "%s" "$1")',
  '[ -n "$START" ] || exit 70',
  'printf "%s\\n" "$START" >"$DIR/start"',
  'printf "%s\\n" "$$" >"$DIR/pid"',
  'exec "$@"',
].join('; ');

/** The owning shell survives pane HUP long enough to stop and collect its direct child. */
const STOP = [
  // biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion, never JavaScript interpolation.
  'prove_child() { RECORDED=; read -r RECORDED 2>/dev/null <"$DIR/start" || :; [ -z "$RECORDED" ] || EXPECTED=$RECORDED; ACTUAL=$(read -r STAT 2>/dev/null <"/proc/$CHILD/stat" || exit 1; REST=${STAT##*) }; set -- $REST; [ "$2" = "$$" ] || exit 1; case "$1" in Z|X|x) exit 1;; esac; shift 19; printf "%s" "$1"); [ -n "$ACTUAL" ] || return 1; [ -n "$EXPECTED" ] || EXPECTED=$ACTUAL; [ "$ACTUAL" = "$EXPECTED" ]; }',
  'write_exit() { printf "%s\\n" "$STATUS" >"$DIR/exit.tmp" && mv "$DIR/exit.tmp" "$DIR/exit"; }',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's last background pid closes the fork/assignment trap window.
  'stop_child() { trap "" HUP TERM; CHILD=${CHILD:-$!}; [ -n "$CHILD" ] || exit 0; EXPECTED=; TERM_SENT=0; LEFT=$GRACE; while :; do if prove_child && [ "$TERM_SENT" -eq 0 ]; then kill -TERM "$CHILD" 2>/dev/null; TERM_SENT=1; fi; [ "$LEFT" -gt 0 ] || break; kill -0 "$CHILD" 2>/dev/null || break; sleep 0.05; LEFT=$((LEFT - 1)); done; if prove_child; then kill -KILL "$CHILD" 2>/dev/null; fi; wait "$CHILD"; STATUS=$?; write_exit; exit 0; }',
  'CHILD=',
  'trap stop_child HUP TERM',
].join('; ');

/** sh retains the pane's pty; only the child redirects all stdio. No daemon persistence is needed after starting the pane. */
export function launchLine(
  directory: string,
  argv: readonly string[],
  generation = 'initial',
  stopGraceMs = 2_000,
): string {
  if (argv.length === 0) throw new Error('a held child needs a command');
  return [
    'umask 077',
    `DIR=${shellWord(directory)}`,
    `GRACE=${Math.ceil(stopGraceMs / 50)}`,
    STOP,
    `[ -p "$DIR/in" ] && [ ! -L "$DIR/in" ] || exit ${PIPE_REFUSED_STATUS}`,
    `printf '%s %s\\n' ${shellWord(generation)} "$TMUX_PANE" >"$DIR/identity.tmp" && mv "$DIR/identity.tmp" "$DIR/identity"`,
    'exec 3<>"$DIR/in"',
    `sh -c ${shellWord(CHILD)} held-child "$DIR" ${argv.map(shellWord).join(' ')} <&3 3<&- >>"$DIR/out.jsonl" 2>>"$DIR/err.log" & CHILD=$!`,
    'wait "$CHILD"',
    'STATUS=$?',
    'CHILD=',
    'trap - HUP TERM',
    'write_exit',
  ].join('; ');
}

/** Hash the entire, case-sensitive id; names never truncate or prefix-match. */
export function heldSessionName(ferret: string): string {
  return `held-${createHash('sha256').update(ferret).digest('hex')}`;
}
