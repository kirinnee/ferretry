/**
 * THE RULE, "AT LEAST" (docs/call-meter.md): what a running process has used is a true lower bound at every look, so a row
 * claims only that. One command is one LEADER: a process below the ferret's root that leads its own session, with no other
 * leader between it and the root. A leader belongs to a call only when it is the one clear candidate (else `shared`), and a
 * row is written only when the looks covered most of its run (else `none`). Numbers only: no name, text, path or command.
 */
import { PAGE_BYTES, TICK_MS } from './proc.ts';

export interface P {
  readonly pid: number;
  readonly start: number;
  /** Epoch ms the process began (from its start ticks and the look's own time). */
  readonly startMs: number;
  readonly ppid: number;
  readonly sid: number;
  readonly cpu: number;
  readonly kids: number;
  /** Its resident pages. */
  readonly pages: number;
}
export interface Look {
  /** Stamped by the reader after the reading. */
  readonly at: number;
  readonly procs: readonly P[];
}
/** A leader and the most it was seen to have used. */
export interface Leader {
  readonly key: string;
  readonly startMs: number;
  seenAt: number;
  /** The most CPU (utime+stime+cutime+cstime of its living tree), in ticks. */
  ticks: number;
  /** The most resident pages of the LARGEST SINGLE process of its tree at one look: never a sum (forked pages are shared). */
  pages: number;
  /** The first look that did not see it. */
  goneAt?: number;
}
/** How a call's command is found: `plain` and `background` (Claude's Bash, the flag says which) and `codex` (hands a long command back: followed if still alive at the end) have a window of 2 s; a `script` (Codex's `exec`) runs several commands: its window is its whole run. */
export type Mode = 'plain' | 'background' | 'codex' | 'script';
export interface Heard {
  readonly id: string;
  readonly start: number;
  readonly end?: number;
  readonly mode: Mode;
}
export type Verdict =
  | { readonly wait: true }
  | { readonly how: 'seen'; readonly cpuMs: number; readonly peakBytes: number; readonly seenMs: number }
  | { readonly how: 'shared'; readonly reason: '2' | '3' | '4' }
  | { readonly how: 'none'; readonly reason: 'short' | '8' };

const BEFORE_MS = 300;
const AFTER_MS = 2_000;
/** A foreground command must still have been there at a look this far before its call's end. */
const CLEAR_MS = 500;
/** A hook that ran on after a command ended: another leader gone this near before the call's end may be the call's real command. */
const GUARD_MS = 10_000;
/** A command that ran longer than this and was not seen is not measured (never "too short"). */
const SHORT_MS = 3_000;
const COVER = 0.8;
const key = (p: Pick<P, 'pid' | 'start'>): string => `${p.pid}:${p.start}`;
const shared = (reason: '2' | '3' | '4'): Verdict => ({ how: 'shared', reason });
const unseen = (ranMs: number): Verdict => ({ how: 'none', reason: ranMs > SHORT_MS ? '8' : 'short' });

/** Folds one look into the ferret's leaders: the topmost session leaders below `root`, what they use, and which are gone. */
export function track(leaders: Map<string, Leader>, look: Look, root: number): void {
  const kids = new Map<number, P[]>();
  for (const p of look.procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const seen = new Set<string>();
  const tops: P[] = [];
  const roots = [root];
  while (roots.length > 0) {
    for (const c of kids.get(roots.shift() as number) ?? []) {
      if (c.sid === c.pid) tops.push(c);
      else roots.push(c.pid);
    }
  }
  for (const top of tops) {
    let ticks = 0;
    let pages = 0;
    const queue = [top];
    while (queue.length > 0) {
      const p = queue.shift() as P;
      ticks += p.cpu + p.kids;
      pages = Math.max(pages, p.pages);
      queue.push(...(kids.get(p.pid) ?? []));
    }
    const rec = leaders.get(key(top)) ?? { key: key(top), startMs: top.startMs, seenAt: look.at, ticks: 0, pages: 0 };
    rec.seenAt = look.at;
    rec.ticks = Math.max(rec.ticks, ticks);
    rec.pages = Math.max(rec.pages, pages);
    leaders.set(rec.key, rec);
    seen.add(rec.key);
  }
  for (const rec of leaders.values()) if (!seen.has(rec.key) && rec.goneAt === undefined) rec.goneAt = look.at;
}

/**
 * A plain call returns when its command ends: its leader was there at the last clear look before the end and is gone at the first
 * look after it. So a leader that began in the window, fits that, and is the only one that does is the call's, whatever else ran.
 * Undefined: nothing fits (the old rule judges, and says why there is no number).
 */
function judgeByEnd(
  call: Heard,
  shells: readonly Heard[],
  all: readonly Leader[],
  looks: readonly number[],
): Verdict | undefined {
  const end = call.end as number;
  const after = looks.find(at => at >= end);
  const clear = looks.filter(at => at <= end - CLEAR_MS).at(-1);
  if (after === undefined || clear === undefined) return undefined;
  const fits = all.filter(
    l =>
      l.startMs >= call.start - BEFORE_MS &&
      l.startMs <= end &&
      l.startMs <= clear &&
      (l.goneAt === undefined || l.goneAt > clear) &&
      l.goneAt !== undefined &&
      l.goneAt <= after,
  );
  const [one] = fits;
  if (one === undefined) return undefined;
  // Two calls that ended in the same look gap fit both leaders: neither number is told apart.
  if (fits.length > 1)
    return shared(
      shells.some(o => o.id !== call.id && Math.abs(o.start - call.start) <= AFTER_MS + BEFORE_MS) ? '3' : '2',
    );
  if (one.startMs > call.start + AFTER_MS) return shared('2'); // began later than the window
  // Another leader of the call's window that went just before the end: ours may have ended, then a hook ran on.
  if (
    all.some(
      l =>
        l !== one &&
        l.startMs >= call.start - BEFORE_MS &&
        l.startMs <= end &&
        l.goneAt !== undefined &&
        l.goneAt >= end - GUARD_MS &&
        l.goneAt <= end,
    )
  )
    return shared('2');
  const seenMs = one.seenAt - one.startMs;
  if (seenMs < COVER * (end - one.startMs)) return unseen(end - one.startMs);
  return { how: 'seen', cpuMs: one.ticks * TICK_MS, peakBytes: one.pages * PAGE_BYTES, seenMs };
}

/** The row of one shell call. `shells` are every shell call heard of this ferret; `looks` the times of its looks. */
export function judge(
  call: Heard,
  shells: readonly Heard[],
  leaders: Iterable<Leader>,
  looks: readonly number[],
): Verdict {
  const { end, mode } = call;
  if (end === undefined) return { how: 'none', reason: '8' };
  // Never a leader that began after the call ended; a script's window is its whole run, any other call's is 2 s.
  const to = mode === 'script' ? end : Math.min(call.start + AFTER_MS, end);
  const all = [...leaders];
  const byEnd = mode === 'plain' ? judgeByEnd(call, shells, all, looks) : undefined;
  if (byEnd !== undefined) return byEnd;
  const mine = all.filter(l => l.startMs >= call.start - BEFORE_MS && l.startMs <= to);
  if (mine.length === 0) return unseen(end - call.start);
  // Another leader that began while the call ran is somebody else's work beside it.
  if (mine.length > 1 || all.some(l => l.startMs > to && l.startMs <= end))
    return shared(mode === 'script' ? '3' : '2');
  if (shells.some(o => o.id !== call.id && Math.abs(o.start - call.start) <= AFTER_MS + BEFORE_MS)) return shared('3');
  const leader = mine[0] as Leader;
  const after = looks.find(at => at >= end);
  if (after === undefined) return { wait: true };
  const gone = leader.goneAt !== undefined && leader.goneAt <= after;
  if (!gone && mode === 'plain') return shared('4'); // still there: somebody else's
  if (leader.goneAt === undefined) return { wait: true }; // followed until it is gone
  if (gone && mode !== 'background') {
    // A foreground command was still there at the last look clearly before the call's end: one gone by then is not its.
    const clear = looks.filter(at => at <= end - CLEAR_MS).at(-1);
    if (clear !== undefined && leader.goneAt <= clear) return shared('2');
  }
  const until = gone && mode !== 'background' ? end : leader.goneAt;
  const seenMs = leader.seenAt - leader.startMs;
  if (seenMs < COVER * (until - leader.startMs)) return unseen(until - leader.startMs);
  return { how: 'seen', cpuMs: leader.ticks * TICK_MS, peakBytes: leader.pages * PAGE_BYTES, seenMs };
}
