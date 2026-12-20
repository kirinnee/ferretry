#!/usr/bin/env bun
/**
 * Ends what a test run left behind when the run itself was KILLED, so its own teardown never ran.
 *
 * WHY. `scripts/test/swept.sh` sweeps its run root as it exits, and a bare `bun test` sweeps nothing. A run that is
 * killed with SIGKILL (a timeout, an agent that was stopped, the out-of-memory killer) reaches neither, and its Chrome,
 * stand-in Chrome, tmux servers and daemons are adopted by the user manager and run for days.
 *
 * HOW. Each run has one root under the temporary directory (`fyt.XXXXXX`) that every child inherits as `TMPDIR`, and a
 * record beside it, in {@link recordsFolder}, that names its owner by pid AND start time AND the process table the pid
 * belongs to (pid namespace and boot, `process-identity.ts`). A detached shell looks every few seconds whether that owner
 * still runs; once it PROVABLY does not, it runs the two sweeps (`tmux-sweep.ts`, `leak-sweep.ts --owner-gone`) on that
 * root. Nothing but that root is ever swept. The shell is adopted by init at once and has a session of its own, so a kill
 * of the run's process tree or group does not reach it.
 *
 * AN OWNER THAT CANNOT BE READ IS NOT A DEAD OWNER. A lookup that fails for any reason but "no such process" (a permission
 * error, no `/bin/ps`), and a record made in another pid namespace than the reader's (a container sharing the temporary
 * base sees a live run's pid as absent), are `unknown`: the watcher keeps looking, and a scan skips the root. A watcher
 * that has read nothing but `unknown` for {@link UNKNOWN_LOOKS} looks ends without sweeping and leaves the record, so a
 * reader that CAN decide still does.
 *
 * A KILL THAT TOOK THE WATCHER TOO (a whole cgroup) is made good by the next run: {@link watchRun} also starts a
 * watcher for every root whose recorded owner is provably gone, and that one sweeps at once.
 *
 * Who calls it: `swept.sh` (the command line below) for its own root, which is deleted with its owner; and
 * `run-guard.ts`, the preload of every tier, for a bare `bun test`, whose root stays because a person may want its files.
 *
 * Usage: `leak-watch.ts <owner pid> <root>`
 */
import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { namespaceToken, ownerStatus, startOf as processStart } from './process-identity.ts';

export { startOf } from './process-identity.ts';

/** The only folders that are run roots: what `swept.sh` and `run-guard.ts` make. */
export const RUN_ROOT = /\/fyt\.[A-Za-z0-9]{6}$/u;

const WATCH_SECONDS = 3;
/** Looks, one after another, that find the owner `unknown` before the watcher gives up and leaves the root and its record alone (an hour). */
const UNKNOWN_LOOKS = 1200;

export interface RunOwner {
  readonly pid: number;
  /** Whether the root's files outlive the run. */
  readonly keep: boolean;
  readonly start: string;
  /** The process table the pid was recorded in (`namespaceToken()`). */
  readonly space: string;
}

/**
 * One file per watched root, named as the root is: `<pid> <keep|delete> <start time> <process table>`. A folder of its own because a
 * busy machine's `/tmp` holds hundreds of thousands of names, too many to list at the start of every run. It is this
 * user's alone: one somebody else made is refused.
 */
export function recordsFolder(base: string): string {
  const uid = process.getuid?.() ?? 0;
  const folder = join(base, `fyt-owners.${uid}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const made = lstatSync(folder);
  if (!made.isDirectory() || made.uid !== uid) throw new Error(`${folder} is not this user's folder`);
  return folder;
}

export function readOwner(root: string): RunOwner | undefined {
  try {
    const record = readFileSync(join(recordsFolder(dirname(root)), basename(root)), 'utf8');
    const [, pid, files, start, space] = /^(\d+) (keep|delete) (\S+) (\S+)\n$/u.exec(record) ?? [];
    return pid === undefined || start === undefined || space === undefined
      ? undefined
      : { pid: Number(pid), keep: files === 'keep', start, space };
  } catch {
    return undefined;
  }
}

/**
 * Whether `root` is a run root THIS user made and still has the record of: a real folder (never a link) this user owns,
 * with an owner record beside it. The marker a sweep that goes by command line requires before it signals anything.
 */
export function ownedRoot(root: string): boolean {
  if (!RUN_ROOT.test(root)) return false;
  try {
    const made = lstatSync(root);
    return (
      made.isDirectory() &&
      !made.isSymbolicLink() &&
      made.uid === (process.getuid?.() ?? 0) &&
      readOwner(root) !== undefined
    );
  } catch {
    return false;
  }
}

/**
 * The run roots in `base` whose recorded owner PROVABLY no longer runs. A root with no record is nobody's to judge, and a
 * root whose owner cannot be told (another pid namespace, an unreadable table) is left alone.
 */
export const abandonedRoots = (base: string, status: typeof ownerStatus = ownerStatus): readonly string[] =>
  readdirSync(recordsFolder(base))
    .map(name => join(base, name))
    .filter(root => {
      if (!RUN_ROOT.test(root)) return false;
      const owner = readOwner(root);
      return owner !== undefined && status(owner) === 'gone';
    });

/**
 * `$1` bun, `$2` this folder, `$3` the root, `$4` the owner's pid, `$5` its start time, `$6` keep or delete, `$7` the
 * record, `$8` the process table the owner was recorded in. A root that went away with its owner was swept by it. The
 * record is removed last, so a sweep cut short is done again by the next run. A sweep that fails, is refused or leaves
 * something alone for want of proof keeps BOTH the root and the record.
 *
 * `status` answers running, gone or unknown, and only `gone` sweeps: it mirrors `ownerStatus` in `process-identity.ts`
 * (the same table, "no such process" or another start time is gone, anything it cannot read is unknown). A watcher that
 * reads `unknown` for {@link UNKNOWN_LOOKS} looks in a row ends and leaves the root and its record for a reader that can tell.
 */
/** The shell function that reads an owner: `status <pid> <start> <process table>` prints running, gone or unknown. */
export const STATUS = `status() {
  pid=$1 want=$2 table=$3
  if [ -r /proc/self/stat ]; then
    here=$(readlink /proc/self/ns/pid 2>/dev/null) boot=
    { read -r boot < /proc/sys/kernel/random/boot_id; } 2>/dev/null
    [ "\${here:-none}/\${boot:-none}" = "$table" ] || { echo unknown; return; }
    line=
    if { read -r line < "/proc/$pid/stat"; } 2>/dev/null; then
      set -f; set -- \${line##*) }
      case "$1" in Z|X) echo gone; return ;; esac
      if [ "\${20}" = "$want" ]; then echo running; else echo gone; fi
    elif [ -e "/proc/$pid" ]; then echo unknown
    else echo gone; fi
  else
    [ "$table" = host ] && [ -x /bin/ps ] || { echo unknown; return; }
    out=$(/bin/ps -o stat= -o lstart= -p "$pid" 2>/dev/null); rc=$?
    if [ -z "$out" ]; then
      if [ "$rc" -eq 1 ]; then echo gone; else echo unknown; fi
      return
    fi
    set -f; set -- $out
    case "$1" in Z*) echo gone; return ;; esac
    shift; now=$(IFS=_; echo "$*")
    if [ "$now" = "$want" ]; then echo running; else echo gone; fi
  fi
}`;

const WATCH = `trap '' HUP INT TERM
cd /
${STATUS}
unknown=0
while :; do
  state=$(status "$4" "$5" "$8")
  [ "$state" = gone ] && break
  if [ "$state" = unknown ]; then
    unknown=$((unknown + 1))
    [ "$unknown" -ge ${String(UNKNOWN_LOOKS)} ] && exit 0
  else
    unknown=0
  fi
  sleep ${String(WATCH_SECONDS)} || exit 1
done
if [ -d "$3" ] && [ ! -L "$3" ]; then
  swept=yes
  "$1" "$2/tmux-sweep.ts" "$3" || swept=no
  "$1" "$2/leak-sweep.ts" --owner-gone "$3" || swept=no
  [ "$swept" = yes ] || exit 0
  [ "$6" = delete ] && rm -rf -- "$3"
fi
rm -f -- "$7"`;

/** Starts the detached watcher of `root` for `owner` (`watchRun` records the owner first). */
export function startWatcher(root: string, owner: RunOwner): void {
  const record = join(recordsFolder(dirname(root)), basename(root));
  const files = owner.keep ? 'keep' : 'delete';
  const words = [process.execPath, import.meta.dir, root, String(owner.pid), owner.start, files, record, owner.space];
  // The outer shell ends at once, so the watcher is nobody's child; `detached` gives it a session of its own, and
  // `unref` lets this process end without waiting for it.
  spawn('/bin/sh', ['-c', '/bin/sh -c "$@" &', 'leak-watch', WATCH, 'leak-watch', ...words], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

/** Records who owns `root`, watches it, and has every abandoned root beside it swept. */
export function watchRun(root: string, pid: number, files: 'keep' | 'delete'): void {
  if (!RUN_ROOT.test(root)) throw new Error(`${root} is not a run root`);
  const start = processStart(pid);
  if (start === undefined) return;
  for (const abandoned of abandonedRoots(dirname(root))) {
    const owner = readOwner(abandoned);
    if (owner !== undefined) startWatcher(abandoned, owner);
  }
  const owner: RunOwner = { pid, start, keep: files === 'keep', space: namespaceToken() };
  writeFileSync(join(recordsFolder(dirname(root)), basename(root)), `${pid} ${files} ${start} ${owner.space}\n`, {
    mode: 0o600,
  });
  startWatcher(root, owner);
}

if (import.meta.main) {
  const [pid, root] = process.argv.slice(2);
  if (pid === undefined || root === undefined || !/^\d+$/u.test(pid)) {
    console.error('usage: leak-watch.ts <owner pid> <root>');
    process.exit(2);
  }
  watchRun(root, Number(pid), 'delete');
}
