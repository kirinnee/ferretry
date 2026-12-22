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
  readonly pages: number;
}
export interface Look {
  /** Stamped in the worker after the reading. */
  readonly at: number;
  readonly procs: readonly P[];
  /** Only the known leaders' trees were read (no root, no newcomers): a leader missing from it is gone. */
  readonly partial?: boolean;
}
/** A leader and the most it was seen to have used. */
export interface Leader {
  readonly key: string;
  readonly startMs: number;
  seenAt: number;
  /** The most CPU (utime+stime+cutime+cstime of its living tree), in ticks. */
  ticks: number;
  /** The most resident pages of its living tree at one look. */
  pages: number;
  /** The first look that did not see it. */
  goneAt?: number;
}
export interface Heard {
  readonly id: string;
  readonly start: number;
  readonly end?: number;
  /** The call itself asked to run in the background (one yes/no from the client). */
  readonly background: boolean;
}
export type Verdict =
  | { readonly wait: true }
  | { readonly how: 'seen'; readonly cpuMs: number; readonly peakBytes: number; readonly seenMs: number }
  | { readonly how: 'shared'; readonly reason: '2' | '3' | '4' }
  | { readonly how: 'none'; readonly reason: '1' | 'short' | '8' };

const WINDOW_BEFORE_MS = 300;
const WINDOW_AFTER_MS = 2000;
const COVER = 0.8;
export const key = (p: Pick<P, 'pid' | 'start'>): string => `${p.pid}:${p.start}`;

/** Folds one look into the ferret's leaders: the topmost session leaders below `root`, what they use, and which are gone. */
export function track(leaders: Map<string, Leader>, look: Look, root: number): void {
  const kids = new Map<number, P[]>();
  for (const p of look.procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  const seen = new Set<string>();
  // A partial look has no root: its tops are the leaders it was asked about, found again by pid and start.
  const tops: P[] = look.partial ? look.procs.filter(p => leaders.has(key(p))) : [];
  const roots = look.partial ? [] : [root];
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
      pages += p.pages;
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

/** The row of one shell call. `shells` are every shell call heard of this ferret; `looks` the times of its looks. */
export function judge(
  call: Heard,
  shells: readonly Heard[],
  leaders: Iterable<Leader>,
  looks: readonly number[],
): Verdict {
  if (call.end === undefined) return { how: 'none', reason: '8' };
  const near = [...leaders].filter(
    l => l.startMs >= call.start - WINDOW_BEFORE_MS && l.startMs <= call.start + WINDOW_AFTER_MS,
  );
  if (near.length === 0) return { how: 'none', reason: '1' };
  if (near.length > 1) return { how: 'shared', reason: '2' };
  if (shells.some(o => o.id !== call.id && Math.abs(o.start - call.start) <= WINDOW_AFTER_MS + WINDOW_BEFORE_MS))
    return { how: 'shared', reason: '3' };
  const leader = near[0] as Leader;
  const after = looks.find(at => at >= (call.end as number));
  if (after === undefined) return { wait: true };
  const gone = leader.goneAt !== undefined && leader.goneAt <= after;
  if (!gone && !call.background) return { how: 'shared', reason: '4' }; // still there: somebody else's
  if (leader.goneAt === undefined) return { wait: true };
  const end = call.background ? leader.goneAt : call.end;
  if (end <= leader.startMs) return { how: 'none', reason: '1' }; // it began after the call ended: not this call's
  const seenMs = leader.seenAt - leader.startMs;
  if (seenMs < COVER * (end - leader.startMs)) return { how: 'none', reason: 'short' };
  return { how: 'seen', cpuMs: leader.ticks * TICK_MS, peakBytes: leader.pages * PAGE_BYTES, seenMs };
}
