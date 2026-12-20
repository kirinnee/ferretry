import { type SpawnPort, TIED_GRACE_SECONDS } from '../contract/ports.ts';

/**
 * A child that cannot outlive this daemon: the command that starts a program together with a watcher that ends it.
 * `SpawnOptions.tied` asks for it; {@link tiedStartArguments} is the one place the wrapper is written, so a plugin
 * never names a shell, never writes the watcher and never says whose child it is.
 *
 * WHY. Chrome does not notice that the daemon which started it is gone. A daemon killed with SIGKILL runs no teardown,
 * so its Chrome (and some 40 processes under it), the private display and the sign-in window's VNC were adopted by the
 * user manager and ran until somebody found them.
 *
 * HOW. `/bin/sh` starts a small watcher in the background and then `exec`s the program, so the pid the daemon holds is
 * the program's own and its stdio is untouched. The watcher looks every {@link WATCH_SECONDS} seconds:
 * - the program is gone (its pid is free, a zombie, or another process by now): the watcher leaves;
 * - the program's parent is no longer the daemon: the daemon died. SIGTERM, up to {@link TIED_GRACE_SECONDS} looks, SIGKILL.
 *
 * The program is known by its pid AND its start time. They are read again before each signal, so a recycled pid is never
 * signalled once the process that held it is gone. GAP (declared): between that read and the `kill` there is a window of a
 * few microseconds in which the program could end and its pid be reused; a shell has no `pidfd`, so nothing closes it. The
 * window is a single `kill` after a `read`, and the program must have exited and a new process taken the same pid inside it.
 *
 * WHAT THE PLUGIN DECIDES. Only whether a start is tied (`tied: true`) and which program. The kernel checks that program
 * against the plugin's own `permissions.spawn`, exactly as for an untied start, and only then runs the fixed wrapper; the
 * plugin holds no shell grant, so it cannot pass a shell its own arguments. The owner is this process (the daemon),
 * never a value the plugin names.
 *
 * THE GRACE covers a program that supervises another (a `timeout` around a VNC server): its own escalation from TERM to
 * KILL must finish inside {@link TIED_GRACE_SECONDS}, or the watcher's KILL of the supervisor would end it before it ended
 * what it supervises. Browsers' supervisor keeps that bound (`vncSupervisorKillAfterSeconds`, with a test).
 *
 * ONE MECHANISM ON LINUX AND macOS: `/proc` where there is one, `/bin/ps` otherwise. Linux's parent-death signal would
 * need a helper program, fires when the starting THREAD ends, and does not exist on macOS.
 *
 * A daemon that died before the shell began is caught by the first line: the shell's parent is not the daemon, so the
 * program is never started (exit 125).
 *
 * GAP: something that kills the watcher too (`kill -9` of a whole cgroup or of every process by name) leaves nothing to
 * end a program that survived it, and a host that does not say when a process started gets no watcher.
 */

/** How often the watcher looks. One `sleep` is the whole cost of a look on Linux. */
const WATCH_SECONDS = 2;
/** Sets `parent` and `now` (the start time) for the pid in `$1`; fails when there is no such live process. */
const LOOK = `look() {
  parent= now= line=
  if [ -r /proc/self/stat ]; then
    { read -r line < "/proc/$1/stat"; } 2>/dev/null || return 1
    set -f; set -- \${line##*) }
    case "$1" in Z|X) return 1 ;; esac
    parent=$2 now=\${20}
  else
    set -f; set -- $(/bin/ps -o ppid= -o stat= -o lstart= -p "$1" 2>/dev/null)
    case "$2" in Z*) return 1 ;; esac
    parent=$1; [ $# -gt 2 ] && shift 2 && now="$*"
  fi
  [ -n "$now" ]
}`;

/** `$1` the program's pid, `$2` the daemon's, `$3` the program's start time. */
const WATCH = `trap '' HUP INT TERM
PATH="$PATH:/usr/bin:/bin:/run/current-system/sw/bin"
cd /
pid=$1 owner=$2 start=$3
${LOOK}
same() { look "$pid" && [ "$now" = "$start" ]; }
while same; do
  if [ "$parent" != "$owner" ]; then
    same && kill -TERM "$pid" 2>/dev/null
    left=${String(TIED_GRACE_SECONDS)}
    while [ "$left" -gt 0 ] && same; do sleep 1 || break; left=$((left - 1)); done
    same && kill -KILL "$pid" 2>/dev/null
    exit 0
  fi
  sleep ${String(WATCH_SECONDS)} || exit 1
done`;

/** `$1` the daemon's pid, `$2` the watcher's script, then the program and its arguments. */
const START = `owner=$1 watch=$2; shift 2
if [ "$PPID" != "$owner" ]; then echo "the daemon that asked for $1 is gone; it was not started" >&2; exit 125; fi
${LOOK}
if look "$$"; then
  ( /bin/sh -c "$watch" tied-watch "$$" "$owner" "$now" </dev/null >/dev/null 2>&1 3>&- 4>&- 5>&- 6>&- & )
fi
exec "$@"`;

/** The only program a tied start runs: not a plugin's choice and never in a manifest. */
export const TIED_SHELL = '/bin/sh';

/** The shell and arguments that start `program` tied to `owner` (this daemon's pid). */
export const tiedStartArguments = (
  owner: number,
  program: string,
  args: readonly string[],
): { readonly program: string; readonly args: readonly string[] } => ({
  program: TIED_SHELL,
  args: ['-c', START, 'tied-start', String(owner), WATCH, program, ...args],
});

/** `SpawnOptions.tied` is `true` or absent, never another value. */
export function tiedAsked<T extends { readonly tied?: unknown }>(
  options: T | undefined,
): options is T & { readonly tied: true } {
  const asked = options?.tied;
  if (asked === undefined) return false;
  if (asked !== true) throw new Error('SpawnOptions.tied is true or absent, never another value.');
  return true;
}

/** `options` without `tied`, which the adapter below the wrapper does not know. */
export function withoutTied<T extends object>(options: T): Omit<T, 'tied'> {
  const { tied: _tied, ...rest } = options as T & { tied?: unknown };
  return rest;
}

/** The start `base` gives for a tied request: the wrapper runs, owned by this process. */
export const startTied = (
  base: Pick<SpawnPort, 'start'>,
  program: string,
  args: readonly string[],
  options: object | undefined,
  owner: number = process.pid,
): ReturnType<SpawnPort['start']> => {
  const wrapped = tiedStartArguments(owner, program, args);
  return base.start(wrapped.program, wrapped.args, withoutTied(options ?? {}));
};
