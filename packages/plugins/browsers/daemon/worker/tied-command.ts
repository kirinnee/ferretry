import type { SpawnPort } from '@ferretry/kernel/contract';

/**
 * A child that cannot outlive this daemon: the command that starts a program together with a watcher that ends it.
 *
 * WHY. Chrome does not notice that the daemon which started it is gone. A daemon killed with SIGKILL runs no teardown,
 * so its Chrome (and some 40 processes under it), the private display and the sign-in window's VNC were adopted by the
 * user manager and ran until somebody found them.
 *
 * HOW. `/bin/sh` starts a small watcher in the background and then `exec`s the program, so the pid the daemon holds is
 * the program's own and its stdio is untouched. The watcher looks every {@link WATCH_SECONDS} seconds:
 * - the program is gone (its pid is free, a zombie, or another process by now): the watcher leaves;
 * - the program's parent is no longer the daemon: the daemon died. SIGTERM, up to {@link TERM_LOOKS} more looks, SIGKILL.
 *
 * The program is known by its pid AND its start time, read again before every signal, so a recycled pid is never
 * signalled. The watcher holds none of the program's pipes (a held stderr would hide that it exited), starts in `/` (so
 * it pins no folder) and ignores the signals a terminal or a service manager sends to the whole group.
 *
 * ONE MECHANISM ON LINUX AND macOS: `/proc` where there is one, `/bin/ps` otherwise. Linux's parent-death signal would
 * need a helper program, fires when the starting THREAD ends, and does not exist on macOS.
 *
 * A daemon that died before the shell began is caught by the first line: the shell's parent is not the daemon, so the
 * program is never started.
 *
 * GAP: something that kills the watcher too (`kill -9` of a whole cgroup or of every process by name) leaves nothing to
 * end a program that survived it, and a host that does not say when a process started gets no watcher. The next daemon's boot sweep (`control/adapters/profile-store.ts`) ends a Chrome then.
 */

/** How often the watcher looks. One `sleep` is the whole cost of a look on Linux. */
const WATCH_SECONDS = 2;
/** Looks, one second apart, that a program is given between SIGTERM and SIGKILL: long enough to write a profile out. */
const TERM_LOOKS = 5;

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
    kill -TERM "$pid" 2>/dev/null
    left=${String(TERM_LOOKS)}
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

const TIED_SHELL = '/bin/sh';

/**
 * `spawn` with every long-lived child it starts tied to `owner`, the process that starts it (this daemon). What `run`
 * runs to completion is bounded by the kernel already and is passed through.
 */
export const tiedSpawn = (
  spawn: Pick<SpawnPort, 'start' | 'run'>,
  owner: number,
): Pick<SpawnPort, 'start' | 'run'> => ({
  run: async (program, args, options) => await spawn.run(program, args, options),
  start: (program, args, options) =>
    spawn.start(TIED_SHELL, ['-c', START, 'tied-start', String(owner), WATCH, program, ...args], options),
});
