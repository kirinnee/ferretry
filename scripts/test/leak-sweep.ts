#!/usr/bin/env bun
/**
 * Finds, names, kills and reports every PROCESS a test run left behind — not only tmux servers.
 *
 * WHY. A test run that ends with a child still running is a run that did not end: a daemon a fixture
 * forgot, a Chrome a timed-out test never closed, a `sleep` a harness stand-in started. Left alone it
 * holds ports, files and CPU into the next run, and a runner that waits on it hangs instead of failing.
 * `tmux-sweep.ts` already does this for tmux servers; this does it for everything else.
 *
 * HOW A PROCESS IS KNOWN TO BE THIS RUN'S. `scripts/test/swept.sh` points `TMPDIR` at a root this run
 * alone owns, and every child a test spawns inherits it. So a process whose environment carries
 * `TMPDIR=<root>` belongs to this run, whatever its parent became after a double fork. That is read
 * from `/proc/<pid>/environ`, which only Linux has. Elsewhere there is no native source for a process's arguments AND its
 * identity (a `ps` line loses the argument boundaries), so this sweep leaves every process alone and says so, as the
 * boot inspector of Browsers' profile store does; asked to sweep a killed run there (`--owner-gone`) it exits
 * {@link LEFT_ALONE}, and the run's root and record are kept.
 *
 * A GRACE, NOT A RACE. Some programs end a moment after their parent (Chrome's crash handler). A
 * process is reported only if it is still running after {@link GRACE_MS}; then it is sent SIGTERM, and
 * SIGKILL if it outlives that too.
 *
 * A PROCESS IS A PID AND A START TIME. Every target is bound to the start time it had when it was found, and that is read
 * again right before EACH signal (the SIGTERM, and the SIGKILL after the waits), so a pid that was reused while the sweep
 * waited is never signalled (`process-identity.ts`). GAP (declared): between that read and the `kill` there is a window of
 * microseconds; there is no `pidfd` in Node or Bun to close it.
 *
 * AFTER A KILL (`--owner-gone`, only `leak-watch.ts` passes it) nothing is still being torn down and nobody reads a
 * verdict, so one weaker mark counts too: a process of THIS USER whose own argument is `--user-data-dir=<path>` with
 * the path inside THIS root, compared as a whole path against the root exactly as written and as the file system
 * resolves it (a daemon gives its Chrome an environment of its own, so `TMPDIR` is not on it). Never a name that merely
 * contains the root's basename, never a program that was only handed a path, and only for a root that THIS user made as a
 * real folder and still holds the owner record of (`ownedRoot`): the marker. A tmux server is the tmux sweep's alone.
 *
 * Usage: `leak-sweep.ts [--fail-on-leak] [--owner-gone] [--exit-status <status>] <root>` — prints one line per process
 * it kills, exits 1 with `--fail-on-leak` when it killed any and the command itself had passed, and {@link LEFT_ALONE} when
 * an `--owner-gone` sweep could not prove what it would have to signal.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';
import { ownedRoot } from './leak-watch.ts';
import { type Identified, processTable, signalIfSame, startOf, stillRuns, type TableRow } from './process-identity.ts';
import { deathSignal } from './tmux-sweep.ts';

/** How long a straggler may take to end on its own before it counts as leaked. */
const GRACE_MS = 5_000;
/** How long SIGTERM is given before SIGKILL. */
const TERM_MS = 2_000;
const POLL_MS = 100;
/** The exit of a killed run's sweep that left something alone for want of proof: the run's root and record are kept. */
export const LEFT_ALONE = 3;

export interface LeakedProcess extends Identified {
  readonly args: string;
}

type Reader = (path: string) => string | undefined;

const read: Reader = path => {
  try {
    return readFileSync(path, 'latin1');
  } catch {
    return undefined;
  }
};

/**
 * The processes whose environment names `root` as their TMPDIR, this process and its ancestors excepted. Each is bound to
 * the start time it had when its environment was read (read before and after, and a process that changed between is dropped).
 */
export function processesUnder(
  root: string,
  ancestors: ReadonlySet<number>,
  readProc: Reader = read,
  started: (pid: number) => string | undefined = startOf,
): LeakedProcess[] {
  const marker = `TMPDIR=${root}`;
  const found: LeakedProcess[] = [];
  for (const entry of readdirSync('/proc')) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || ancestors.has(pid)) continue;
    const before = started(pid);
    if (before === undefined) continue;
    const environ = readProc(`/proc/${pid}/environ`);
    if (environ === undefined || !environ.split('\0').includes(marker)) continue;
    const args = (readProc(`/proc/${pid}/cmdline`) ?? '').split('\0').filter(Boolean).join(' ');
    if (started(pid) !== before) continue;
    found.push({ pid, start: before, args: args === '' ? '(no command line)' : args });
  }
  return found;
}

/** A process as the weaker mark reads it: its owner, its program's name, and its arguments. */
export interface CommandLine {
  readonly pid: number;
  /** The user id it runs as, when the host says. */
  readonly uid?: number;
  readonly program: string;
  readonly words: readonly string[];
}

const PROFILE_FLAG = '--user-data-dir=';

/** `path` is `root` or inside it, as whole path segments and with `..` resolved: never a name that merely contains it. */
const within = (path: string, root: string): boolean => {
  const found = resolve(path);
  return found === root || found.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
};

/** The root as written and as the file system resolves it (`/tmp` is `/private/tmp` on macOS): the only two names it has. */
export function rootNames(root: string): readonly string[] {
  const names = new Set([resolve(root)]);
  try {
    names.add(realpathSync(root));
  } catch {
    // Gone: the written name is all there is.
  }
  return [...names];
}

/**
 * Whether a command line belongs to the run at `root`: a process of `uid` (this user) with ONE argument that IS `--user-data-dir=<path>`
 * where `path` lies inside the root, named in full as the root is written or as it resolves. A shell whose script merely
 * quotes such a path has it inside a longer argument and is left alone, and so is a program that was only handed a path
 * (a Node or Bun script reading a file under the run). Nothing here compares a basename.
 */
export function namesRoot(line: CommandLine, roots: readonly string[], uid: number | undefined): boolean {
  if (uid !== undefined && line.uid !== uid) return false;
  return line.words.some(word => {
    if (!word.startsWith(PROFILE_FLAG)) return false;
    const profile = word.slice(PROFILE_FLAG.length);
    return profile.startsWith('/') && !/\s/u.test(profile) && roots.some(root => within(profile, root));
  });
}

/** The user id a Linux process runs as: the first number of `Uid:` in its status. */
const uidOf = (pid: number): number | undefined => {
  const given = /^Uid:\s+(\d+)/mu.exec(read(`/proc/${pid}/status`) ?? '')?.[1];
  return given === undefined ? undefined : Number(given);
};

/**
 * The command lines the weaker mark may judge: only those the host gives as an argument LIST with the identity read
 * beside it. A row with only a flattened line proves no argument, so it is nobody's to signal.
 */
export function commandLines(
  table: readonly TableRow[],
  owner: (pid: number) => number | undefined = uidOf,
  started: (pid: number) => string | undefined = startOf,
): readonly (CommandLine & { readonly start: string })[] {
  return table.flatMap(({ pid, start, words }) => {
    if (words === undefined) return [];
    const uid = owner(pid);
    // The same process throughout: a pid reused since the row was read lends it nobody's user id.
    return started(pid) === start
      ? [{ pid, start, ...(uid === undefined ? {} : { uid }), program: basename(words[0] ?? ''), words }]
      : [];
  });
}

/** This process and every ancestor: the sweep, `swept.sh` and whatever started it. */
function ancestorsOfSelf(readProc: Reader = read): Set<number> {
  const seen = new Set<number>();
  let pid = process.pid;
  while (pid > 1 && !seen.has(pid)) {
    seen.add(pid);
    const status = readProc(`/proc/${pid}/status`);
    const parent = /^PPid:\s+(\d+)/mu.exec(status ?? '')?.[1];
    if (parent === undefined) break;
    pid = Number(parent);
  }
  return seen;
}

/** Waits until none of `targets` runs any more AS THE PROCESS IT WAS FOUND AS, or `withinMs` passes. */
const settle = async (targets: readonly Identified[], withinMs: number) => {
  for (let waited = 0; waited < withinMs && targets.some(each => stillRuns(each)); waited += POLL_MS)
    await Bun.sleep(POLL_MS);
};

/**
 * Signals each target that is still the process it was found as, read again right before its own signal. Answers whether
 * every target could be told: `false` when one could not be read, and so was left alone.
 */
const signal = (targets: readonly Identified[], name: 'SIGTERM' | 'SIGKILL'): boolean =>
  targets.map(target => signalIfSame(target, name)).every(outcome => outcome !== 'unknown');

async function main(args: readonly string[]): Promise<number> {
  const failOnLeak = args.includes('--fail-on-leak');
  const statusAt = args.indexOf('--exit-status');
  const exitStatus = statusAt === -1 ? undefined : Number(args[statusAt + 1]);
  const ownerGone = args.includes('--owner-gone');
  const roots = args.filter(
    (arg, index) =>
      arg !== '--fail-on-leak' &&
      arg !== '--owner-gone' &&
      index !== statusAt &&
      (statusAt === -1 || index !== statusAt + 1),
  );
  const root = roots[0];
  if (roots.length !== 1 || root === undefined) {
    console.error('usage: leak-sweep.ts [--fail-on-leak] [--owner-gone] [--exit-status <status>] <root>');
    return 2;
  }
  // Only ever a run root swept.sh made: a marker that matched a shared TMPDIR could name a sibling's work.
  if (!/^\/(private\/)?tmp\/fyt\.[A-Za-z0-9]+$|^\/.+\/fyt\.[A-Za-z0-9]+$/u.test(root)) {
    console.error(`❌ ${root} is not a run root made by swept.sh — nothing was killed`);
    return 2;
  }
  if (!existsSync('/proc/self/environ')) {
    console.error(
      `⏭️  process leak sweep skipped: no /proc on ${process.platform}, so no process's arguments and identity can be proven; all are left alone (tmux-sweep.ts still ran)`,
    );
    return ownerGone ? LEFT_ALONE : 0;
  }
  // The fallback signals by command line, so it needs the root to be provably this user's run root, not just a matching name.
  if (ownerGone && !ownedRoot(root)) {
    console.error(`❌ ${root} is not a folder this user made with an owner record of its own — nothing was killed`);
    return 2;
  }
  const ancestors = ancestorsOfSelf();
  const marked = processesUnder(root, ancestors);
  const names = rootNames(root);
  const me = process.getuid?.();
  const named: LeakedProcess[] = ownerGone
    ? commandLines(processTable())
        .filter(line => !ancestors.has(line.pid) && namesRoot(line, names, me))
        .map(line => ({ pid: line.pid, start: line.start, args: line.words.join(' ') }))
    : [];
  let leaked = [...marked, ...named.filter(row => !marked.some(each => each.pid === row.pid))];
  if (leaked.length === 0) return 0;
  await settle(leaked, GRACE_MS);
  leaked = leaked.filter(row => stillRuns(row));
  if (leaked.length === 0) return 0;
  const termed = signal(leaked, 'SIGTERM');
  await settle(leaked, TERM_MS);
  const told = signal(leaked, 'SIGKILL') && termed;
  if (ownerGone && !told) return LEFT_ALONE;
  for (const row of leaked) console.error(`🧹 killed leaked process ${String(row.pid)}: ${row.args.slice(0, 300)}`);
  const died = exitStatus === undefined ? undefined : deathSignal(exitStatus);
  if (died !== undefined) {
    console.error(
      `⚠️ the test process died on ${died} before its fixtures could tear down, so these are the crash's leftovers — read the crash above; this is not a fixture leak`,
    );
    return 0;
  }
  if (!failOnLeak) return 0;
  console.error(
    `❌ the test run left ${String(leaked.length)} process(es) running; every fixture must end what it starts (afterAll / finally)`,
  );
  return 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
