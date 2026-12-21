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
 * THE WATCHER DOES NOT DEPEND ON THE CHECKOUT THAT STARTED IT. A test server removes the worktree a run was launched from
 * when the job ends, which can happen before the watcher's next look; a watcher that loaded TypeScript from there would fail
 * to find its script, retry for an hour and leave the root and its record behind. {@link startWatcher} therefore COPIES
 * the four scripts the watcher runs (and the one manifest the tmux sweep reads for the product name) into a private folder
 * of its own beside the records, before it starts, and the watcher runs only those copies and removes that folder when it
 * ends. GAP (declared): a watcher that is killed before it ends (a whole cgroup) leaves its folder (about 100 KB) behind;
 * the watcher the next run starts for the abandoned root has a folder of its own.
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
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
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
 * `$1` bun, `$2` the watcher's own copy of the scripts folder, `$3` the root, `$4` the owner's pid, `$5` its start time, `$6`
 * keep or delete, `$7` the record, `$8` the process table the owner was recorded in, `$9` the watcher's own folder (removed
 * when it ends, whichever way). A root that went away with its owner was swept by it. The
 * record is removed last, so a sweep cut short is done again by the next run. A sweep that fails, is refused or leaves
 * something alone for want of proof keeps BOTH the root and the record.
 *
 * THE WATCHER HAS NO RULE OF ITS OWN FOR "GONE". While `/proc` shows the owner's pid with the recorded start time it simply
 * waits (that answer sweeps nothing). Anything else it asks `ownerStatus` (`process-identity.ts status …`), the same
 * function a scan calls, and only `gone` sweeps: a question that fails is `unknown`. A watcher that reads `unknown` for
 * {@link UNKNOWN_LOOKS} looks in a row ends and leaves the root and its record for a reader that can tell.
 */
/** Succeeds when `/proc` shows pid `$1` with start time `$2`: the cheap look that only ever means "keep waiting". */
const SAME = `same() {
  line=
  { read -r line < "/proc/$1/stat"; } 2>/dev/null || return 1
  want=$2
  set -f; set -- \${line##*) }
  case "$1" in Z|X) return 1 ;; esac
  [ "\${20}" = "$want" ]
}`;

const WATCH = `trap '' HUP INT TERM
trap 'rm -rf -- "$9"' EXIT
cd /
${SAME}
unknown=0
while :; do
  if same "$4" "$5"; then state=running
  else state=$("$1" "$2/process-identity.ts" status "$4" "$5" "$8" 2>/dev/null) || state=unknown
  fi
  case "$state" in
    gone) break ;;
    running) unknown=0 ;;
    *)
      unknown=$((unknown + 1))
      [ "$unknown" -ge ${String(UNKNOWN_LOOKS)} ] && exit 0 ;;
  esac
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

/** What the watcher runs: the scripts themselves, relative to the repository's `scripts/test` folder. */
const WATCHER_SCRIPTS = ['process-identity.ts', 'tmux-sweep.ts', 'leak-sweep.ts', 'leak-watch.ts'] as const;

/**
 * A private copy of what the watcher runs, made BEFORE it starts and laid out as the repository is (`scripts/test/*.ts`
 * beside a root `package.json`, which `tmux-sweep.ts` reads for the product name that names the default state home it
 * must protect). It is complete or it does not exist: built beside its name and renamed into place.
 */
function copyWatcherTools(records: string, source: string): { readonly folder: string; readonly scripts: string } {
  const folder = mkdtempSync(join(records, 'tools.'));
  try {
    const scripts = join(folder, 'scripts', 'test');
    mkdirSync(scripts, { recursive: true });
    for (const name of WATCHER_SCRIPTS) copyFileSync(join(source, name), join(scripts, name));
    copyFileSync(resolve(source, '../../package.json'), join(folder, 'package.json'));
    const ready = `${folder}.ready`;
    renameSync(folder, ready);
    return { folder: ready, scripts: join(ready, 'scripts', 'test') };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Starts the detached watcher of `root` for `owner` (`watchRun` records the owner first). `source` is the folder holding
 * the scripts to copy (this one); the watcher never reads it again, so removing the checkout cannot strand it.
 */
export function startWatcher(root: string, owner: RunOwner, source: string = import.meta.dir): void {
  const record = join(recordsFolder(dirname(root)), basename(root));
  const files = owner.keep ? 'keep' : 'delete';
  const tools = copyWatcherTools(recordsFolder(dirname(root)), source);
  const words = [
    process.execPath,
    tools.scripts,
    root,
    String(owner.pid),
    owner.start,
    files,
    record,
    owner.space,
    tools.folder,
  ];
  // The outer shell ends at once, so the watcher is nobody's child; `detached` gives it a session of its own, and
  // `unref` lets this process end without waiting for it.
  spawn('/bin/sh', ['-c', '/bin/sh -c "$@" &', 'leak-watch', WATCH, 'leak-watch', ...words], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

/**
 * Records who owns `root`, watches it, and has every abandoned root beside it swept. Where the owner or the process table
 * cannot be established nothing is recorded or watched: a record nobody can judge would sweep nothing.
 */
export function watchRun(root: string, pid: number, files: 'keep' | 'delete'): void {
  if (!RUN_ROOT.test(root)) throw new Error(`${root} is not a run root`);
  const start = processStart(pid);
  const space = namespaceToken();
  if (start === undefined || space === undefined) return;
  for (const abandoned of abandonedRoots(dirname(root))) {
    const owner = readOwner(abandoned);
    if (owner !== undefined) startWatcher(abandoned, owner);
  }
  const owner: RunOwner = { pid, start, keep: files === 'keep', space };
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
