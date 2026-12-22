import { TIED_GRACE_SECONDS } from '../contract/ports.ts';

/**
 * A child that cannot outlive this daemon: the watcher the kernel runs BESIDE a program started with `SpawnOptions.tied`.
 * This module is the script and its command line; `adapters/tied-watch.ts` starts it.
 *
 * WHY. Chrome does not notice that the daemon which started it is gone. A daemon killed with SIGKILL runs no teardown,
 * so its Chrome (and some 40 processes under it), the private display and the sign-in window's VNC were adopted by the
 * user manager and ran until somebody found them.
 *
 * HOW. The program is started as any other: itself, with its own arguments, environment, stdio and pipes; nothing wraps
 * it. The kernel then reads that child's start time and starts the watcher with the child's pid, the daemon's pid and
 * that time. The watcher looks every {@link WATCH_SECONDS} seconds:
 * - the program is gone (its pid is free, a zombie, or another process by now): the watcher leaves;
 * - the program's parent is no longer the daemon: the daemon died. SIGTERM, up to {@link TIED_GRACE_SECONDS} looks, SIGKILL.
 *
 * NOTHING THE CALLER CHOSE REACHES THE WATCHER. It is a sibling of the program, not its parent or wrapper: its
 * environment is {@link WATCHER_ENVIRONMENT} and no other (no `PATH`, `IFS`, `ENV`, `BASH_ENV` or `LD_*` of the
 * child's), its shell and its `sleep` are absolute paths the kernel resolved from fixed system folders, and its
 * arguments are numbers and a start time the kernel read itself. A host without those helpers starts no tied child.
 *
 * The program is known by its pid AND its start time. They are read again before each signal, so a recycled pid is never
 * signalled once the process that held it is gone. GAP (declared): between that read and the `kill` there is a window of a
 * few microseconds in which the program could end and its pid be reused; a shell has no `pidfd`, so nothing closes it. The
 * window is a single `kill` after a `read`, and the program must have exited and a new process taken the same pid inside it.
 *
 * WHAT THE PLUGIN DECIDES. Only whether a start is tied (`tied: true`) and which program. The kernel checks that program
 * against the plugin's own `permissions.spawn`, exactly as for an untied start; the plugin holds no shell grant and
 * cannot give the watcher anything. The owner is this process (the daemon), never a value the plugin names.
 *
 * THE GRACE covers a program that supervises another (a `timeout` around a VNC server): its own escalation from TERM to
 * KILL must finish inside {@link TIED_GRACE_SECONDS}, or the watcher's KILL of the supervisor would end it before it ended
 * what it supervises. Browsers' supervisor keeps that bound (`vncSupervisorKillAfterSeconds`, with a test).
 *
 * ONE MECHANISM ON LINUX AND macOS: `/proc` where there is one, `/bin/ps` otherwise. Linux's parent-death signal would
 * need a helper program, fires when the starting THREAD ends, and does not exist on macOS.
 *
 * GAP (declared): the watcher starts in the statement after the program. A daemon killed in the instant between the two
 * leaves that program; so does something that kills the watcher too (`kill -9` of every process by name). A Chrome left
 * that way is what the next daemon start's boot cleanup looks for.
 */

/** How often the watcher looks. One `sleep` is the whole cost of a look on Linux. */
const WATCH_SECONDS = 2;

/** The watcher's whole environment. The two names make `ps` write a start time the same way for every reader. */
export const WATCHER_ENVIRONMENT: Readonly<Record<string, string>> = Object.freeze({ LC_ALL: 'C', TZ: 'UTC0' });

/** The shell the watcher runs in: not a plugin's choice and never in a manifest. */
export const TIED_SHELL = '/bin/sh';

/** `$1` the program's pid, `$2` the daemon's, `$3` the program's start time, `$4` the `sleep` to wait with. */
const WATCH = `trap '' HUP INT TERM
cd /
pid=$1 owner=$2 start=$3 nap=$4
look() {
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
}
same() { look "$pid" && [ "$now" = "$start" ]; }
while same; do
  if [ "$parent" != "$owner" ]; then
    same && kill -TERM "$pid" 2>/dev/null
    left=${String(TIED_GRACE_SECONDS)}
    while [ "$left" -gt 0 ] && same; do "$nap" 1 || break; left=$((left - 1)); done
    same && kill -KILL "$pid" 2>/dev/null
    exit 0
  fi
  "$nap" ${String(WATCH_SECONDS)} || exit 1
done`;

/** The command line of the watcher of the child `pid`, which started at `start` under the daemon `owner`. */
export const watcherArguments = (
  { pid, owner, start }: { readonly pid: number; readonly owner: number; readonly start: string },
  sleep: string,
): readonly string[] => [TIED_SHELL, '-c', WATCH, 'tied-watch', String(pid), String(owner), start, sleep];

/** `SpawnOptions.tied` is `true` or absent, never another value. */
export function tiedAsked<T extends { readonly tied?: unknown }>(
  options: T | undefined,
): options is T & { readonly tied: true } {
  const asked = options?.tied;
  if (asked === undefined) return false;
  if (asked !== true) throw new Error('SpawnOptions.tied is true or absent, never another value.');
  return true;
}
