import { isAgentScope, safeUnitPart, sessionOfScope } from '../../lib/cgroups/scope.ts';
import type { PaneProcessHost } from './tmux-runner.ts';

/**
 * Ending a ferret's pane is not the same as ending its tmux session. `kill-session` sends the pane's process a SIGHUP and
 * says nothing more: an agent that ignores it (or a helper such as `fy mcp serve` that was reparented) keeps running, and
 * so does the `systemd-run` scope around it, for as long as one process is left in it. A stop therefore NAMES every
 * process under the session's panes BEFORE the kill (afterwards the survivors are children of init and no tree leads to
 * them), and after the kill ends every one of them still running (SIGTERM, then SIGKILL), or says it could not.
 */

/** One process of a session, by pid AND start: a reused pid is not the process that was named. */
export interface DoomedProcess {
  readonly pid: number;
  readonly start: number;
  /** Exact recorded scope membership, when this target came from a scope enumeration. */
  readonly scope?: string;
  /** The pane tree this process belonged to; ancestor checks stop at that boundary. */
  readonly root?: number;
  /** Descendant ownership is proved afresh from this ferret's id, without authorising any scope sweep. */
  readonly ferret?: string;
  /** Whose stop this is: a target that moved to another group meanwhile is ours again only when the manager proves it with this id. */
  readonly owner?: string;
}

export interface ProcessSnapshot extends DoomedProcess {
  readonly ppid: number;
  readonly scope: string;
}

export interface TreeEndTimes {
  /** How long a process is given to leave after the session was killed, then after SIGTERM, then after SIGKILL. */
  readonly stepMs: number;
  readonly pollMs: number;
}

/** How often the walk up the parents starts anew at once when a parent ended between two reads; the next poll asks again after that. */
const WALKS = 3;

/**
 * What one look says of a named process. Two readings must never be mixed up: `ended` (no such process, or its number has another
 * start) lets a stop finish; `not-known` does not: a parent ended while the look read it, the kernel gave no answer, or the process
 * stands in another group and nothing proves whose it is there. `protected` is a sure answer too: it is, or stands under, this
 * daemon, or it moved into another ferret's group, and is left alone. `running` carries the target as it stands NOW.
 */
type Standing =
  | { readonly kind: 'ended' }
  | { readonly kind: 'protected' }
  | { readonly kind: 'not-known' }
  | { readonly kind: 'running'; readonly target: DoomedProcess };
const ENDED: Standing = { kind: 'ended' };
const PROTECTED: Standing = { kind: 'protected' };
const NOT_KNOWN: Standing = { kind: 'not-known' };

/**
 * The rows of a tree that are protected or stand below a protected one. Rows are parents before children, so one pass does it.
 * A parent counts only when it stands in this tree or is the daemon itself: a helper whose parent just ended is adopted by init or
 * the user manager, which are on the daemon's own chain of parents and protect nobody else.
 */
function protectedRows(
  root: number,
  rows: readonly { readonly pid: number; readonly ppid: number }[],
  chain: readonly number[],
): Set<number> {
  const pruned = new Set(chain);
  const within = new Set([root, ...rows.map(row => row.pid)]);
  for (const row of rows)
    if (pruned.has(row.pid) || (pruned.has(row.ppid) && (within.has(row.ppid) || row.ppid === chain[0])))
      pruned.add(row.pid);
  return pruned;
}

export const DEFAULT_TREE_END_TIMES: TreeEndTimes = Object.freeze({ stepMs: 2_000, pollMs: 50 });

const unitOf = (group: string): string => group.split('/').at(-1) ?? '';
/** The group a desktop gives a program of the person's, and a browser takes by itself: `app-<name>-<number>.scope`. */
const APP_GROUP = /^app-.+\.scope$/u;
/** Another ferret's group. Without the ferret's id only the group it was named in can say whose is whose. */
const isTheirs = (unit: string, ferret: string | undefined, was?: string): boolean =>
  isAgentScope(unit) &&
  (ferret === undefined
    ? was === undefined || sessionOfScope(unit) !== sessionOfScope(was)
    : sessionOfScope(unit) !== safeUnitPart(ferret));

/**
 * Whose is a process that stands below a pane of this ferret (a host with a procfs)? The ferret's own, by its parents, whatever group it
 * stands in: with limits off there is no group to prove it by, tmux takes a pane into one of its own, and a program may put itself in
 * another (`systemd-run --user --scope`, a browser with a window). Leaving those out let the stop say it was done while they ran. The
 * exceptions are another ferret's group and a program of the person's own ({@link personal}). Where the manager proves the ferret's own group, it is asked again before each signal.
 */
async function claim(
  host: PaneProcessHost,
  row: DoomedProcess,
  ferret: string | undefined,
): Promise<DoomedProcess | undefined> {
  const now = await host.processOf?.(row.pid);
  if (now?.start !== row.start || isTheirs(unitOf(now.scope), ferret)) return undefined;
  const owned = ferret === undefined ? undefined : await host.ownedProcess?.(row.pid, ferret);
  return owned?.start === row.start ? { ...row, scope: owned.scope, ferret } : { ...row, scope: now.scope };
}

/**
 * The rows below a pane that are a program of the PERSON's: a ferret that opened a page when no browser ran is the parent of the person's
 * own browser, with all their windows. Such a program takes itself into a group of the desktop's; what it started stays with it. A pane
 * that stands in such a group itself (a daemon started by hand from a desktop's terminal) says nothing of what is below it there.
 */
async function personal(
  host: PaneProcessHost,
  root: number,
  rows: readonly { readonly pid: number; readonly ppid: number }[],
): Promise<ReadonlyMap<number, string>> {
  const found = new Map<number, string>();
  if (host.processOf === undefined) return found;
  const paneGroup = (await host.processOf(root))?.scope;
  // Parents stand before their children.
  for (const row of rows) {
    const above = found.get(row.ppid);
    const group = above === undefined ? (await host.processOf(row.pid))?.scope : undefined;
    if (above !== undefined) found.set(row.pid, above);
    else if (group !== undefined && group !== paneGroup && APP_GROUP.test(unitOf(group)))
      found.set(row.pid, unitOf(group));
  }
  return found;
}

/**
 * Names what a stop has to end: each root, what stands below it, and the members of the recorded launch scope. Only a verified launch
 * record authorises a scope sweep; a live root PID never selects the scope to sweep. Pruned subtrees win over both sources.
 *
 * A root is a pane's own process by its number, or a process this stop has ALREADY named: that one counts only while its number still
 * has the start it was named with. A number alone would let a second look claim a stranger who was given it meanwhile.
 */
export async function nameDoomed(
  host: PaneProcessHost,
  roots: readonly (number | DoomedProcess)[],
  scope?: string,
  ferret?: string,
  leftAlone: (pid: number, group: string) => void = () => {},
): Promise<readonly DoomedProcess[]> {
  const protectedChain = await host.protectedPids();
  const protectedPids = new Set(protectedChain);
  const pruned = new Set(protectedPids);
  const named = new Map<number, DoomedProcess>();
  for (const asked of roots) {
    const known = typeof asked === 'number' ? undefined : asked;
    const root = typeof asked === 'number' ? asked : asked.pid;
    if (!Number.isSafeInteger(root) || root <= 1 || protectedPids.has(root)) continue;
    // Gone, or not read? A root that could not be read throws: a stop that cannot name its programs must not go on as if none ran.
    const start = await rootStart(host, root);
    if (start === undefined || (known !== undefined && known.start !== start)) continue;
    const tree = await host.tree(root);
    const after = await rootStart(host, root);
    // The number was given to another process while the tree was read: the rows may be that one's.
    if (after !== undefined && after !== start) continue;
    named.set(root, { pid: root, start, root });
    if (tree.kind !== 'read') {
      // A root that ended meanwhile has no tree. One that still runs has, and what it started would not be named.
      if (after === start)
        throw new Error(`could not read what process ${String(root)} started, so it was not stopped (${tree.reason})`);
      continue;
    }
    const below = protectedRows(root, tree.rows, protectedChain);
    const persons = await personal(host, root, tree.rows);
    for (const row of tree.rows) {
      const group = persons.get(row.pid);
      if (group !== undefined && !persons.has(row.ppid)) leftAlone(row.pid, group);
      if (below.has(row.pid) || group !== undefined) pruned.add(row.pid);
      else if (row.pid > 1) named.set(row.pid, { pid: row.pid, start: row.start, root });
    }
  }
  const descendants: DoomedProcess[] = [];
  for (const row of named.values()) {
    if (pruned.has(row.pid)) continue;
    if (host.processOf !== undefined) {
      const ours = await claim(host, row, ferret);
      if (ours !== undefined) descendants.push(ours);
    } else if (scope === undefined) descendants.push(row);
  }
  const ofThisStop = (row: DoomedProcess): DoomedProcess => (ferret === undefined ? row : { ...row, owner: ferret });
  if (scope === undefined) return descendants.map(ofThisStop);
  // Scope ownership is an independent launch fact. Never infer it from a root, even when that PID still exists.
  const members = (await host.scopeMembers?.(scope, ferret)) ?? [];
  if (members.some(row => protectedPids.has(row.pid))) return [];
  const swept = members
    .filter(row => !pruned.has(row.pid))
    .map(row => {
      const tree = named.get(row.pid);
      return tree?.start === row.start ? { ...row, root: tree.root } : row;
    });
  const targets = new Map(swept.map(row => [row.pid, row]));
  for (const row of descendants) targets.set(row.pid, row);
  return [...targets.values()].map(ofThisStop);
}

/** The start of a pane's own process, or `undefined` when it is gone. One quiet read is asked a second time, in the way that can fail loudly. */
async function rootStart(host: PaneProcessHost, root: number): Promise<number | undefined> {
  return (await host.startOf(root)) ?? (await host.processOf?.(root))?.start;
}

/** The target as it stands now: the same number AND start, in the group it was named in or in one proved to be its ferret's. */
async function locate(host: PaneProcessHost, target: DoomedProcess): Promise<Standing> {
  try {
    if (host.processOf === undefined)
      return (await host.startOf(target.pid)) === target.start ? { kind: 'running', target } : ENDED;
    const fresh = await host.processOf(target.pid);
    if (fresh?.start !== target.start) return ENDED;
    if (target.scope === undefined || fresh.scope === target.scope) return { kind: 'running', target };
    // It runs, elsewhere: tmux or our own put-back moved the pane while this stop is on, or it is somebody else's now.
    const unit = unitOf(fresh.scope);
    if (isTheirs(unit, target.owner, unitOf(target.scope)) || APP_GROUP.test(unit)) return PROTECTED;
    const owned = target.owner === undefined ? undefined : await host.ownedProcess?.(target.pid, target.owner);
    if (owned?.start === target.start && owned.scope === fresh.scope)
      return { kind: 'running', target: { ...target, scope: fresh.scope } };
    // Named below the pane, it is the ferret's by its parents, there too. Named by its group alone, it left what proved it.
    return target.root === undefined
      ? NOT_KNOWN
      : { kind: 'running', target: { ...target, scope: fresh.scope, ferret: undefined } };
  } catch {
    // A read that failed (no free file handle, no permission, a manager that does not answer) says nothing about the process.
    return NOT_KNOWN;
  }
}

/** One walk up the parents of a process, to the pane's root: does it stand under this daemon? */
async function walkUp(
  host: PaneProcessHost,
  target: DoomedProcess,
  chain: readonly number[],
): Promise<'clear' | 'protected' | 'not-known'> {
  const read = async (pid: number) => await host.processOf?.(pid).catch(() => undefined);
  let current = await read(target.pid);
  if (current === undefined) return 'not-known';
  if (current.ppid === chain[0]) return 'protected';
  for (let depth = 0; current.pid !== target.root && current.ppid > 1; depth += 1) {
    if (current.ppid === chain[0]) return 'protected';
    // More parents than any real chain has: nothing was proved, so nothing is signalled and nothing is called gone.
    if (depth >= 64) return 'not-known';
    // An orphan can be adopted by our shared user manager/subreaper. That ancestor is never a signal target, but
    // its whole subtree is not protected: that would include every ferret. The daemon itself IS a subtree boundary.
    if (chain.includes(current.ppid)) return 'clear';
    const parent = await read(current.ppid);
    // The parent ended between the two reads, most often because this very stop ended it: its child has a new one by now.
    if (parent === undefined) return 'not-known';
    current = parent;
  }
  return 'clear';
}

/** Where one named process stands, with fresh protection and ancestor proof. */
async function standingOf(host: PaneProcessHost, named: DoomedProcess): Promise<Standing> {
  if (!Number.isSafeInteger(named.pid) || named.pid <= 1) return PROTECTED;
  if (host.processOf !== undefined && named.scope === undefined) return PROTECTED;
  const located = await locate(host, named);
  if (located.kind !== 'running') return located;
  const { target } = located;
  const chain = await host.protectedPids();
  if (chain.includes(target.pid)) return PROTECTED;
  if (target.root !== undefined && target.root !== target.pid) {
    const tree = await host.tree(target.root);
    if (tree.kind === 'read' && protectedRows(target.root, tree.rows, chain).has(target.pid)) return PROTECTED;
  }
  if (host.processOf === undefined) return located;
  for (let walk = 0; walk < WALKS; walk += 1) {
    const seen = await walkUp(host, target, chain);
    if (seen === 'protected') return PROTECTED;
    const now = await locate(host, target);
    if (now.kind !== 'running') return now;
    if (seen === 'clear') return now;
  }
  return NOT_KNOWN;
}

/** What is left to end. "Not known" is left too: only a sure answer may let a stop say it is done. */
async function stillRunning(
  host: PaneProcessHost,
  doomed: readonly DoomedProcess[],
): Promise<readonly DoomedProcess[]> {
  const left: DoomedProcess[] = [];
  for (const process of doomed) {
    const { kind } = await standingOf(host, process);
    if (kind === 'running' || kind === 'not-known') left.push(process);
  }
  return left;
}

/** One signal to one process that may have it, and whether it went out. ONE last identity read stands immediately before it. */
async function send(host: PaneProcessHost, named: DoomedProcess, signal: 'SIGTERM' | 'SIGKILL'): Promise<boolean> {
  const standing = await standingOf(host, named);
  if (standing.kind !== 'running') return false;
  const { target } = standing;
  if (host.processOf !== undefined && target.ferret !== undefined) {
    const owned = await host.ownedProcess?.(target.pid, target.ferret).catch(() => undefined);
    if (owned?.start !== target.start || owned.scope !== target.scope) return false;
  }
  const last = await locate(host, target);
  if (last.kind !== 'running' || last.target.scope !== target.scope) return false;
  try {
    host.signal(target.pid, signal);
  } catch (error) {
    // Gone already is what was wanted; a refusal (EPERM) shows as a survivor below, and is said.
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH' && (error as NodeJS.ErrnoException).code !== 'EPERM')
      throw error;
  }
  return true;
}

/**
 * Waits for the named processes to leave, up to one step, and returns what is left. With a `signal` each gets it ONCE; one that could
 * not have it at the first look (its parent was just ending, the manager did not answer) is asked again at every poll.
 */
async function untilGone(
  host: PaneProcessHost,
  doomed: readonly DoomedProcess[],
  sleep: (ms: number) => Promise<void>,
  times: TreeEndTimes,
  signal?: 'SIGTERM' | 'SIGKILL',
): Promise<readonly DoomedProcess[]> {
  const signalled = new Set<DoomedProcess>();
  const signalLeft = async (left: readonly DoomedProcess[]): Promise<void> => {
    if (signal === undefined) return;
    for (const target of left) if (!signalled.has(target) && (await send(host, target, signal))) signalled.add(target);
  };
  await signalLeft(doomed);
  let left = await stillRunning(host, doomed);
  for (let waited = 0; left.length > 0 && waited < times.stepMs; waited += times.pollMs) {
    await sleep(times.pollMs);
    await signalLeft(left);
    left = await stillRunning(host, left);
  }
  return left;
}

/** A stop that could not end everything, with what is left: the next stop of the same session begins with it. */
export class StillRunningError extends Error {
  constructor(
    session: string,
    readonly left: readonly DoomedProcess[],
  ) {
    super(
      `could not end every process of ${session} (pid ${left.map(process => process.pid).join(', ')} still runs), so it was not stopped; it may still be running`,
    );
  }
}

/** The same process twice is one: by number and start. The first of the two stays. */
export function withoutTwins(rows: readonly DoomedProcess[]): readonly DoomedProcess[] {
  const kept = new Map<string, DoomedProcess>();
  for (const row of rows) {
    const key = `${String(row.pid)}:${String(row.start)}`;
    if (!kept.has(key)) kept.set(key, row);
  }
  return [...kept.values()];
}

/** How often what is left is looked over for programs that started after the naming: an agent that never stops starting some is said. */
const LOOKS = 5;

/**
 * Ends every process of `doomed` that is still running, and returns only once none is. Throws, naming the session and the
 * pids, when one survives SIGKILL: the caller must then NOT report the ferret stopped.
 *
 * `nameAgain` names once more after the session was killed, below the processes that still run and in the recorded group: what the
 * agent started between the first naming and the kill is on no list, and would outlive the ferret unseen.
 */
export async function endDoomed(
  host: PaneProcessHost,
  doomed: readonly DoomedProcess[],
  session: string,
  sleep: (ms: number) => Promise<void>,
  times: TreeEndTimes = DEFAULT_TREE_END_TIMES,
  nameAgain: (roots: readonly DoomedProcess[]) => Promise<readonly DoomedProcess[]> = async () => [],
): Promise<void> {
  const key = (process: DoomedProcess): string => `${String(process.pid)}:${String(process.start)}`;
  const seen = new Set(doomed.map(key));
  const later = async (left: readonly DoomedProcess[]): Promise<readonly DoomedProcess[]> => {
    const found = (await nameAgain(left)).filter(process => !seen.has(key(process)));
    for (const process of found) seen.add(key(process));
    return found;
  };
  let left = await untilGone(host, doomed, sleep, times);
  left = [...left, ...(await later(left))];
  if (left.length > 0) {
    left = await untilGone(host, left, sleep, times, 'SIGTERM');
    left = [...left, ...(await later(left))];
  }
  for (let look = 0; left.length > 0 && look < LOOKS; look += 1) {
    left = await untilGone(host, left, sleep, times, 'SIGKILL');
    const found = await later(left);
    if (found.length === 0) break;
    left = [...left, ...found];
  }
  if (left.length === 0) return;
  throw new StillRunningError(session, left);
}
