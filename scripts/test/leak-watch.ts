#!/usr/bin/env bun
/**
 * Ends what a test run left behind when the run itself was KILLED, so its own teardown never ran.
 *
 * WHY. `scripts/test/swept.sh` sweeps its run root as it exits, and a bare `bun test` sweeps nothing. A run that is
 * killed with SIGKILL (a timeout, an agent that was stopped, the out-of-memory killer) reaches neither, and its Chrome,
 * stand-in Chrome, tmux servers and daemons are adopted by the user manager and run for days.
 *
 * HOW. Each run has one root under the temporary directory (`fyt.XXXXXX`) that every child inherits as `TMPDIR`, and a
 * record beside it, in {@link recordsFolder}, that names its owner by pid AND start time. A detached shell looks every few seconds
 * whether that owner still runs; once it does not, it runs the two sweeps (`tmux-sweep.ts`, `leak-sweep.ts
 * --owner-gone`) on that root. Nothing but that root is ever swept. The shell is adopted by init at once and has a
 * session of its own, so a kill of the run's process tree or group does not reach it.
 *
 * A KILL THAT TOOK THE WATCHER TOO (a whole cgroup) is made good by the next run: {@link watchRun} also starts a
 * watcher for every root whose recorded owner is gone, and that one sweeps at once.
 *
 * Who calls it: `swept.sh` (the command line below) for its own root, which is deleted with its owner; and
 * `run-guard.ts`, the preload of every tier, for a bare `bun test`, whose root stays because a person may want its files.
 *
 * Usage: `leak-watch.ts <owner pid> <root>`
 */
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** The only folders that are run roots: what `swept.sh` and `run-guard.ts` make. */
export const RUN_ROOT = /\/fyt\.[A-Za-z0-9]{6}$/u;

const WATCH_SECONDS = 3;

/** When the process under `pid` started, as the host tells it; `undefined` when there is none. */
export function startOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    // Field 22, counted after the parenthesised command name.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    if (process.platform === 'linux') return undefined;
    const listed = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' });
    return listed.stdout?.trim().split(/\s+/u).join('_') || undefined;
  }
}

interface RunOwner {
  readonly pid: number;
  /** Whether the root's files outlive the run. */
  readonly keep: boolean;
  readonly start: string;
}

/**
 * One file per watched root, named as the root is: `<pid> <keep|delete> <start time>`. A folder of its own because a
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

function readOwner(root: string): RunOwner | undefined {
  try {
    const record = readFileSync(join(recordsFolder(dirname(root)), basename(root)), 'utf8');
    const [, pid, files, start] = /^(\d+) (keep|delete) (\S+)\n$/u.exec(record) ?? [];
    return pid === undefined || start === undefined ? undefined : { pid: Number(pid), keep: files === 'keep', start };
  } catch {
    return undefined;
  }
}

/** The run roots in `base` whose recorded owner no longer runs. A root with no record is nobody's to judge. */
export const abandonedRoots = (base: string, started: typeof startOf = startOf): readonly string[] =>
  readdirSync(recordsFolder(base))
    .map(name => join(base, name))
    .filter(root => {
      if (!RUN_ROOT.test(root)) return false;
      const owner = readOwner(root);
      return owner !== undefined && started(owner.pid) !== owner.start;
    });

/**
 * `$1` bun, `$2` this folder, `$3` the root, `$4` the owner's pid, `$5` its start time, `$6` keep or delete, `$7` the
 * record. A root that went away with its owner was swept by it. The record is removed last, so a sweep cut short is done again by the next run.
 */
const WATCH = `trap '' HUP INT TERM
cd /
started() {
  if [ -r /proc/self/stat ]; then
    line=; { read -r line < "/proc/$1/stat"; } 2>/dev/null || return 1
    set -f; set -- \${line##*) }; echo "\${20}"
  else
    set -f; set -- $(/bin/ps -o lstart= -p "$1"); (IFS=_; echo "$*")
  fi
}
while [ "$(started "$4")" = "$5" ]; do sleep ${String(WATCH_SECONDS)} || exit 1; done
if [ -d "$3" ]; then
  "$1" "$2/tmux-sweep.ts" "$3"
  "$1" "$2/leak-sweep.ts" --owner-gone "$3"
  [ "$6" = delete ] && rm -rf -- "$3"
fi
rm -f -- "$7"`;

function startWatcher(root: string, owner: RunOwner): void {
  const record = join(recordsFolder(dirname(root)), basename(root));
  const files = owner.keep ? 'keep' : 'delete';
  const words = [process.execPath, import.meta.dir, root, String(owner.pid), owner.start, files, record];
  // The outer shell ends at once, so the watcher is nobody's child; `detached` gives it a session of its own.
  spawnSync('/bin/sh', ['-c', '/bin/sh -c "$@" &', 'leak-watch', WATCH, 'leak-watch', ...words], {
    detached: true,
    stdio: 'ignore',
  });
}

/** Records who owns `root`, watches it, and has every abandoned root beside it swept. */
export function watchRun(root: string, pid: number, files: 'keep' | 'delete'): void {
  if (!RUN_ROOT.test(root)) throw new Error(`${root} is not a run root`);
  const start = startOf(pid);
  if (start === undefined) return;
  for (const abandoned of abandonedRoots(dirname(root))) {
    const owner = readOwner(abandoned);
    if (owner !== undefined) startWatcher(abandoned, owner);
  }
  const owner = { pid, start, keep: files === 'keep' };
  writeFileSync(join(recordsFolder(dirname(root)), basename(root)), `${pid} ${files} ${start}\n`, { mode: 0o600 });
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
