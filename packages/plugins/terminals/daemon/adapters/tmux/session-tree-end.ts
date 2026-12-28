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
 * What one look says of a named process. Two readings must never be mixed up: `ended` (its number, start or group is not the
 * named one any more) lets a stop finish, `not-known` (a parent ended while the look read it) does not. `protected` is a sure
 * answer: it is, or stands under, this daemon, and is left alone.
 */
type Standing = 'ended' | 'protected' | 'running' | 'not-known';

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

/**
 * Pane descendants need individual ownership proof on Linux; only a verified launch record authorises a scope sweep.
 * Pruned subtrees win over both sources. A live root PID never selects the scope to sweep.
 */
export async function nameDoomed(
  host: PaneProcessHost,
  roots: readonly number[],
  scope?: string,
  ferret?: string,
): Promise<readonly DoomedProcess[]> {
  const protectedChain = await host.protectedPids();
  const protectedPids = new Set(protectedChain);
  const pruned = new Set(protectedPids);
  const named = new Map<number, DoomedProcess>();
  for (const root of roots) {
    if (!Number.isSafeInteger(root) || root <= 1 || protectedPids.has(root)) continue;
    const start = await host.startOf(root).catch(() => undefined);
    if (start === undefined) continue;
    named.set(root, { pid: root, start, root });
    const tree = await host.tree(root).catch(() => undefined);
    if (tree !== undefined && tree.kind === 'read') {
      const below = protectedRows(root, tree.rows, protectedChain);
      for (const row of tree.rows) {
        if (below.has(row.pid)) pruned.add(row.pid);
        else if (row.pid > 1) named.set(row.pid, { pid: row.pid, start: row.start, root });
      }
    }
  }
  const descendants: DoomedProcess[] = [];
  for (const row of named.values()) {
    if (pruned.has(row.pid)) continue;
    if (host.processOf === undefined && scope === undefined) descendants.push(row);
    else if (ferret !== undefined) {
      const owned = await host.ownedProcess?.(row.pid, ferret);
      if (owned?.start === row.start) descendants.push({ ...row, scope: owned.scope, ferret });
    }
  }
  if (scope === undefined) return descendants;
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
  return [...targets.values()];
}

/** The named one still: the same number AND start, and the group it was named in. */
async function isStill(host: PaneProcessHost, target: DoomedProcess): Promise<boolean> {
  if (host.processOf === undefined) return (await host.startOf(target.pid)) === target.start;
  const fresh = await host.processOf(target.pid);
  return fresh?.start === target.start && (target.scope === undefined || fresh.scope === target.scope);
}

/** One walk up the parents of a process, to the pane's root: does it stand under this daemon? */
async function walkUp(
  host: PaneProcessHost,
  target: DoomedProcess,
  chain: readonly number[],
): Promise<'clear' | 'protected' | 'not-known'> {
  let current = await host.processOf?.(target.pid);
  if (current === undefined) return 'not-known';
  if (current.ppid === chain[0]) return 'protected';
  for (let depth = 0; current.pid !== target.root && current.ppid > 1; depth += 1) {
    if (current.ppid === chain[0]) return 'protected';
    // More parents than any real chain has: nothing was proved, so nothing is signalled and nothing is called gone.
    if (depth >= 64) return 'not-known';
    // An orphan can be adopted by our shared user manager/subreaper. That ancestor is never a signal target, but
    // its whole subtree is not protected: that would include every ferret. The daemon itself IS a subtree boundary.
    if (chain.includes(current.ppid)) return 'clear';
    const parent = await host.processOf?.(current.ppid);
    // The parent ended between the two reads, most often because this very stop ended it: its child has a new one by now.
    if (parent === undefined) return 'not-known';
    current = parent;
  }
  return 'clear';
}

/** Fresh protection and ancestor proof of one named process. */
async function standingOf(host: PaneProcessHost, target: DoomedProcess): Promise<Standing> {
  if (!Number.isSafeInteger(target.pid) || target.pid <= 1) return 'protected';
  if (host.processOf !== undefined && target.scope === undefined) return 'protected';
  if (!(await isStill(host, target))) return 'ended';
  const chain = await host.protectedPids();
  if (chain.includes(target.pid)) return 'protected';
  if (target.root !== undefined && target.root !== target.pid) {
    const tree = await host.tree(target.root);
    if (tree.kind === 'read' && protectedRows(target.root, tree.rows, chain).has(target.pid)) return 'protected';
  }
  if (host.processOf === undefined) return 'running';
  for (let walk = 0; walk < WALKS; walk += 1) {
    const seen = await walkUp(host, target, chain);
    if (seen === 'protected') return 'protected';
    if (seen === 'clear') return 'running';
    if (!(await isStill(host, target))) return 'ended';
  }
  return 'not-known';
}

/** What is left to end. "Not known" is left too: only a sure answer may let a stop say it is done. */
async function stillRunning(
  host: PaneProcessHost,
  doomed: readonly DoomedProcess[],
): Promise<readonly DoomedProcess[]> {
  const left: DoomedProcess[] = [];
  for (const process of doomed) {
    const standing = await standingOf(host, process);
    if (standing === 'running' || standing === 'not-known') left.push(process);
  }
  return left;
}

/** One signal to one process that may have it, and whether it went out. ONE last identity read stands immediately before it. */
async function send(host: PaneProcessHost, target: DoomedProcess, signal: 'SIGTERM' | 'SIGKILL'): Promise<boolean> {
  if ((await standingOf(host, target)) !== 'running') return false;
  if (host.processOf !== undefined && target.ferret !== undefined) {
    const owned = await host.ownedProcess?.(target.pid, target.ferret);
    if (owned?.start !== target.start || owned.scope !== target.scope) return false;
  }
  if (!(await isStill(host, target))) return false;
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

/**
 * Ends every process of `doomed` that is still running, and returns only once none is. Throws, naming the session and the
 * pids, when one survives SIGKILL: the caller must then NOT report the ferret stopped.
 */
export async function endDoomed(
  host: PaneProcessHost,
  doomed: readonly DoomedProcess[],
  session: string,
  sleep: (ms: number) => Promise<void>,
  times: TreeEndTimes = DEFAULT_TREE_END_TIMES,
): Promise<void> {
  let left = await untilGone(host, doomed, sleep, times);
  if (left.length > 0) {
    left = await untilGone(host, left, sleep, times, 'SIGTERM');
  }
  if (left.length > 0) {
    left = await untilGone(host, left, sleep, times, 'SIGKILL');
  }
  if (left.length > 0)
    throw new Error(
      `could not end every process of ${session} (pid ${left.map(process => process.pid).join(', ')} still runs), so it was not stopped; it may still be running`,
    );
}
