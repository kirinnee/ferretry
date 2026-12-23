/**
 * THE RULE, "AT LEAST" (docs/call-meter.md): what a running process has used is a true lower bound at every look, so a row
 * claims only that. One command is one LEADER: a process below the ferret's root that leads its own session, with no other
 * leader between it and the root. A leader belongs to a call only when it is the one clear candidate (else `shared`), and a
 * row is written only when the looks covered most of its run (else `none`). Numbers only: no name, text, path or command.
 */
import type { CallTreeStack, CallWord } from '../../../contract/call-meter.ts';
import { PAGE_BYTES, TICK_MS } from './proc.ts';
import { type Book, foldTree, type Stack, treeOf, YOUNG_MS } from './tree.ts';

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
  /** The program word of its name at this look (from the closed list; never the name). */
  readonly word: CallWord;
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
  /** What the processes under it used, by stack of program words (see tree.ts); their sum is never above `ticks`. */
  readonly stacks: Map<string, Stack>;
  /** Ticks held by `stacks` (they only grow). */
  attributed: number;
  /** A program that may have worked elsewhere (nix, docker, ssh, aws) ran under it. */
  away: boolean;
  /** What the tree counted at the last look (dropped once the leader is gone). */
  book?: Book;
}
/**
 * How a call's command is found. `stamped`: Claude wrote when the command really began (`startedAt`, after hooks, permission and
 * queueing), so its own leader is the only one that began just after it; `codex` (Codex's shell tools, which hand a long command
 * back): a window of 2 s from the call's start, followed until gone; `script` (Codex's `exec`): a script of commands, its
 * window is its whole run.
 */
export type Mode = 'stamped' | 'codex' | 'script';
export interface Heard {
  readonly id: string;
  readonly start: number;
  readonly end?: number;
  /** Claude only: when the command really began (its `call-started`), as Claude wrote it. No time: no number. */
  readonly startedAt?: number;
  readonly mode: Mode;
}
export type Verdict =
  | { readonly wait: true }
  | {
      readonly how: 'seen';
      readonly cpuMs: number;
      readonly peakBytes: number | null;
      readonly seenMs: number;
      readonly tree: readonly CallTreeStack[];
      readonly away: boolean;
    }
  | { readonly how: 'shared'; readonly reason: '2' | '3' | '4' }
  | { readonly how: 'none'; readonly reason: 'short' | '8' };

const BEFORE_MS = 300;
const AFTER_MS = 2_000;
/** Claude's command began from this far before to {@link START_W_MS} after its `call-started`. */
const START_BEFORE_MS = 50;
const START_W_MS = 150;
/** A foreground command must still have been there at a look this far before its call's end. */
const CLEAR_MS = 500;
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
    let pages = 0;
    const queue = [top];
    while (queue.length > 0) {
      const p = queue.shift() as P;
      if (look.at - p.startMs >= YOUNG_MS) pages = Math.max(pages, p.pages);
      queue.push(...(kids.get(p.pid) ?? []));
    }
    const rec: Leader = leaders.get(key(top)) ?? {
      key: key(top),
      startMs: top.startMs,
      seenAt: look.at,
      ticks: 0,
      pages: 0,
      stacks: new Map(),
      attributed: 0,
      away: false,
    };
    const living = foldTree(rec, top, look, kids);
    rec.seenAt = look.at;
    // Both are lower bounds of what the command used, so the larger is too; and the stacks can never hold more than the number.
    rec.ticks = Math.max(rec.ticks, living, rec.attributed);
    rec.pages = Math.max(rec.pages, pages);
    leaders.set(rec.key, rec);
    seen.add(rec.key);
  }
  for (const rec of leaders.values())
    if (!seen.has(rec.key) && rec.goneAt === undefined) {
      rec.goneAt = look.at; // the book stays until the leader is pruned: a leader one look loses and the next finds is not new again
    }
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
  const all = [...leaders];
  if (mode === 'stamped') return judgeClaude(call, end, shells, all);
  // Codex: the leaders that began in the window; a script's window is its whole run.
  const to = mode === 'script' ? end : Math.min(call.start + AFTER_MS, end);
  const mine = all.filter(l => l.startMs >= call.start - BEFORE_MS && l.startMs <= to);
  if (mine.length === 0) return unseen(end - call.start);
  if (mine.length > 1 || all.some(l => l.startMs > to && l.startMs <= end))
    return shared(mode === 'script' ? '3' : '2');
  if (shells.some(o => o.id !== call.id && Math.abs(o.start - call.start) <= AFTER_MS + BEFORE_MS)) return shared('3');
  const leader = mine[0] as Leader;
  const after = looks.find(at => at >= end);
  if (after === undefined) return { wait: true };
  const gone = leader.goneAt !== undefined && leader.goneAt <= after;
  if (mode === 'script') {
    // A script's only command must be gone at the end and have been there at the last clear look: a neighbour's long build is neither.
    if (!gone) return shared('4');
    const clear = looks.filter(at => at <= end - CLEAR_MS).at(-1);
    if (clear === undefined || leader.startMs > clear || (leader.goneAt as number) <= clear) return shared('2');
    return counted(leader, end);
  }
  if (leader.goneAt === undefined) return { wait: true }; // Codex's command goes on past its call: followed until gone
  return counted(leader, gone ? end : leader.goneAt);
}

/**
 * Claude wrote when the command began: its own leader is the only one that began from 50 ms before to {@link START_W_MS} after.
 * Nothing else matters (not the call's end, not what ran beside it); its total is taken until it is gone, also when Claude
 * moved it to the background. No record: no number.
 */
function judgeClaude(call: Heard, end: number, shells: readonly Heard[], all: readonly Leader[]): Verdict {
  const at = call.startedAt;
  if (at === undefined) return { how: 'none', reason: '8' };
  const inW = (l: Leader, from: number): boolean =>
    l.startMs >= from - START_BEFORE_MS && l.startMs <= from + START_W_MS;
  const mine = all.filter(l => inW(l, at));
  if (mine.length === 0) return unseen(end - call.start);
  if (mine.length > 1) return shared('2');
  const leader = mine[0] as Leader;
  // A call written before this one's command began (however long before: it may have waited in a queue) that has not said when
  // it began yet may own the same leader: wait for it.
  const beside = shells.filter(
    o => o.id !== call.id && o.mode === 'stamped' && o.start <= at + START_W_MS + START_BEFORE_MS,
  );
  if (beside.some(o => o.startedAt === undefined && o.end === undefined)) return { wait: true };
  if (beside.some(o => o.startedAt !== undefined && inW(leader, o.startedAt))) return shared('3');
  if (leader.goneAt === undefined) return { wait: true }; // followed until it is gone, never judged by the call's end
  return counted(leader, leader.goneAt);
}

/** The numbers of a leader the looks covered at least 80% of until `until`, else too short. */
function counted(leader: Leader, until: number): Verdict {
  const seenMs = leader.seenAt - leader.startMs;
  if (seenMs < COVER * (until - leader.startMs)) return unseen(until - leader.startMs);
  return {
    how: 'seen',
    cpuMs: leader.ticks * TICK_MS,
    peakBytes: leader.pages === 0 ? null : leader.pages * PAGE_BYTES,
    seenMs,
    tree: treeOf(leader.stacks),
    away: leader.away,
  };
}
