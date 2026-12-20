/**
 * THE LAUNCH LINE OF A PANE-HELD CHILD. A child is started inside a tmux pane with its stdin on a named pipe it holds itself
 * (read AND write, so the pipe never reaches end-of-file when a writer goes away), its stdout appended to a file and its
 * stderr to another. The daemon can then stop, restart or lose its own process and the child keeps its stdin, its place in the
 * output file and its life; a new daemon reattaches by path.
 *
 * Measured on Linux (spike S1): `sh` MUST stay the pane's main program. `exec`-ing the child with all three descriptors moved off the
 * pty made tmux see a hangup and kill the pane at once (0 of 10 survived); with `sh` alive 10 of 10 did. So the child runs
 * under `sh`, in the background of that shell, and `sh` waits for it and writes its status.
 */

/** The names of the files one held child owns, inside its private folder. */
export const HELD_FILES = {
  /** The named pipe the child reads. */
  input: 'in',
  /** What the child writes to stdout, appended, never rotated. */
  output: 'out.jsonl',
  /** What the child writes to stderr. Never read as text by the daemon: it can carry a token. */
  errors: 'err.log',
  /** The child's own pid, written by the shell. */
  pid: 'pid',
  /** The child's exit status, written by the shell once, atomically, when the child ends. */
  exit: 'exit',
  /** The lock the one writer holds. */
  lock: 'lock',
  /** The child's start mark, written by the daemon once the pid is known (it tells the child from a later process with that pid). */
  start: 'start',
} as const;

/** Exit status the shell uses when the pipe is missing, is a symlink or is not a pipe. */
export const PIPE_REFUSED_STATUS = 70;

const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/u;

/** One word of a POSIX shell line: unchanged when it holds nothing the shell would read, else single-quoted. */
export function shellWord(word: string): string {
  if (word.includes('\0')) throw new Error('a shell word cannot hold a NUL');
  if (word !== '' && PLAIN.test(word)) return word;
  return `'${word.replaceAll("'", `'"'"'`)}'`;
}

/**
 * The shell line that runs `argv` as a pane-held child whose files are in `directory`.
 *  - `umask 077`: the files are the owner's only, whatever the daemon's umask is.
 *  - the guard: opening a missing path `<>` would make a REGULAR file and the child would see end-of-file at once; a symlink
 *    could point elsewhere. Anything but a real pipe refuses, with {@link PIPE_REFUSED_STATUS}.
 *  - `exec 3<>in` holds the pipe both ways, then `<&3 3<&-` gives it to the child as stdin and closes the spare descriptor.
 */
export function launchLine(directory: string, argv: readonly string[]): string {
  if (argv.length === 0) throw new Error('a held child needs a command');
  const dir = shellWord(directory);
  const file = (name: string): string => `"$DIR/${name}"`;
  const command = argv.map(shellWord).join(' ');
  return [
    'umask 077',
    `DIR=${dir}`,
    `[ -p ${file(HELD_FILES.input)} ] && [ ! -L ${file(HELD_FILES.input)} ] || exit ${PIPE_REFUSED_STATUS}`,
    `exec 3<>${file(HELD_FILES.input)}`,
    // `&` ends its own statement: a `;` after it is a syntax error.
    `${command} <&3 3<&- >>${file(HELD_FILES.output)} 2>>${file(HELD_FILES.errors)} & CHILD=$!`,
    `echo "$CHILD" >${file(HELD_FILES.pid)}`,
    `wait "$CHILD"`,
    `STATUS=$?`,
    `echo "$STATUS" >${file(`${HELD_FILES.exit}.tmp`)} && mv ${file(`${HELD_FILES.exit}.tmp`)} ${file(HELD_FILES.exit)}`,
  ].join('; ');
}

const SESSION_UNSAFE = /[^a-z0-9_.-]/gu;

/** The tmux session a ferret's held child lives in: a lowercase name no ferret's own session can share. */
export function heldSessionName(ferret: string): string {
  const safe = ferret.toLowerCase().replaceAll(SESSION_UNSAFE, '-').slice(0, 100);
  return `held-${safe === '' ? 'x' : safe}`;
}
