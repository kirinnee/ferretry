/**
 * THE TREE OF ONE COMMAND (docs/call-meter.md): what the processes under a command's leader used, by STACK of program words
 * from the leader down (`direnv > bash > bun`; equal neighbours joined). No tick is counted twice, and the SUM of the stacks is
 * never above what the command used. One stack alone is not a lower bound (see the second point):
 *
 * - A process's own CPU is attributed by its INCREASE since the last look, to the stack it has at THIS look. When its word changed
 *   since the last look (it ran another program: `nix` became `bun`), that increase could belong to either word, so it is attributed
 *   to NONE: it stays in "not told apart", and no number leans to one side.
 * - When a child ends, its ticks move into its parent's `cutime`. What was already counted for the children that went away
 *   (with everything under them, and what was still waiting to be matched) is subtracted from that rise first; what is left belongs
 *   to children too short to be seen AND to the last stretch of children that were seen (what they used after the look that last
 *   saw them), and goes to the stack `<parent's stack> > short` (never to the parent itself).
 * - A process younger than 100 ms still shows its parent's name (between fork and exec): it takes its parent's word and no memory.
 *
 * Numbers and closed words only: this file never sees a name, a path or a command line.
 */
import { AWAY_WORDS, type CallTreeStack, type CallWord } from '../../../contract/call-meter.ts';
import { PAGE_BYTES, TICK_MS } from './proc.ts';
import type { Leader, Look, P } from './rule.ts';

/** A process younger than this at a look still shows its parent's name and memory. */
export const YOUNG_MS = 100;
export const LIMITS = {
  /** Stacks a leader keeps while it runs; the rest are added to `other`. */
  held: 64,
  /** Stacks a row keeps: the largest 19 and `other`. */
  row: 20,
  /** Words deep a stack goes; a deeper process is counted at its ancestor of this depth. */
  depth: 8,
  /** Absent this long, a process's book entry is dropped (a process that has gone never comes back: its start ticks are in its key). */
  forgetMs: 60_000,
} as const;
const OTHER: readonly CallWord[] = ['other'];

export interface Stack {
  readonly words: readonly CallWord[];
  /** Ticks (1/100 s) attributed to the stack. */
  ticks: number;
  /** Ms a process at this stack was seen alive across two looks (never more than the time between the first and the last look that saw it). */
  aliveMs: number;
  /** Ms of that with nothing running under it (no child at either look, none ended between them). */
  selfMs: number;
  /** Resident pages of the largest single old-enough process seen at the stack. */
  pages: number;
}

interface Seen {
  own: number;
  kids: number;
  at: number;
  /** The word it had at that look: a different one now means it ran another program since. */
  word: CallWord;
  /**
   * Its living children at the last look, and what each one's whole tree had used (`utime+stime+cutime+cstime` of the child and
   * of everything living under it): when the child ends together with what is under it, all of that moves into this process's
   * `cutime`, and all of it was counted already.
   */
  children: Map<string, number>;
}

/** What a leader's tree remembers between looks: per process what was counted, per parent what went away uncounted-against. */
export interface Book {
  readonly procs: Map<string, Seen>;
  readonly pending: Map<string, number>;
}
const newBook = (): Book => ({ procs: new Map(), pending: new Map() });

const keyOf = (p: Pick<P, 'pid' | 'start'>): string => `${p.pid}:${p.start}`;
const stackKey = (words: readonly CallWord[]): string => words.join('>');
const isAway = (w: CallWord): boolean => AWAY_WORDS.includes(w);

/** `words` plus `word`, an equal neighbour joined and the depth capped. */
const push = (words: readonly CallWord[], word: CallWord): readonly CallWord[] =>
  words.at(-1) === word || words.length >= LIMITS.depth ? words : [...words, word];

function stackOf(rec: Leader, words: readonly CallWord[]): Stack {
  const key = stackKey(words);
  const known = rec.stacks.get(key);
  if (known !== undefined) return known;
  const held = rec.stacks.size >= LIMITS.held - 1; // one place stays free for `other`
  const use = held ? OTHER : words;
  const useKey = stackKey(use);
  const have = rec.stacks.get(useKey);
  if (have !== undefined) return have;
  const made: Stack = { words: use, ticks: 0, aliveMs: 0, selfMs: 0, pages: 0 };
  rec.stacks.set(useKey, made);
  return made;
}

/**
 * Folds one look of ONE leader's living tree into its stacks. Returns the tree's own living sum (`utime+stime+cutime+cstime` of
 * every process in it, in ticks), which the caller keeps as the leader's CPU beside the sum the stacks hold.
 */
export function foldTree(rec: Leader, top: P, look: Look, kids: ReadonlyMap<number, readonly P[]>): number {
  rec.book ??= newBook();
  const book = rec.book;
  const nodes: { p: P; words: readonly CallWord[]; young: boolean; word: CallWord }[] = [];
  const queue: { p: P; words: readonly CallWord[]; word: CallWord }[] = [{ p: top, words: [], word: 'other' }];
  while (queue.length > 0) {
    const { p, words: above, word: parent } = queue.shift() as (typeof queue)[number];
    const young = look.at - p.startMs < YOUNG_MS;
    const word = young ? parent : p.word;
    const words = push(above, word);
    nodes.push({ p, words, young, word });
    for (const c of kids.get(p.pid) ?? []) queue.push({ p: c, words, word });
  }
  const present = new Set(nodes.map(n => keyOf(n.p)));
  const whole = new Map<string, number>();
  const alive = new Map<string, number>();
  const alone = new Map<string, number>();
  let living = 0;
  for (const { p, words, young, word } of nodes) {
    living += p.cpu + p.kids;
    const k = keyOf(p);
    const before = book.procs.get(k);
    const grew = Math.max(0, p.cpu - (before?.own ?? 0));
    // It ran another program since the last look: what it used, and the time it was alive, since then could be either's, so it is
    // attributed to neither (its short children from before the change go with them).
    const changed = before !== undefined && before.word !== p.word;
    const own = changed ? 0 : grew;
    const rise = Math.max(0, p.kids - (before?.kids ?? 0));
    let avail = book.pending.get(k) ?? 0;
    for (const [child, used] of before?.children ?? []) if (!present.has(child)) avail += used;
    const taken = Math.min(rise, avail);
    book.pending.set(k, avail - taken);
    const short = rise - taken;
    if (own > 0) stackOf(rec, words).ticks += own;
    const told = changed ? 0 : short;
    if (told > 0) stackOf(rec, [...words, 'short']).ticks += told;
    rec.attributed += own + told;
    if (isAway(word)) rec.away = true;
    const stack = stackOf(rec, words);
    if (!young) stack.pages = Math.max(stack.pages, p.pages);
    if (before !== undefined && !changed) {
      const sk = stackKey(stack.words);
      // From the look before this one at the earliest: a process a look missed does not add the time of that look twice (two side by side).
      const since = look.at - Math.max(before.at, rec.seenAt);
      alive.set(sk, Math.max(alive.get(sk) ?? 0, since));
      // Alone, ABOUT: no child at either look and none whose ticks reached its `cutime` in between. A child that used under 10 ms moves
      // nothing there, so this is a good guess of the process's own time, not a lower bound.
      if (before.children.size === 0 && !kids.has(p.pid) && rise === 0)
        alone.set(sk, Math.max(alone.get(sk) ?? 0, since));
    }
    book.procs.set(k, { own: p.cpu, kids: p.kids, at: look.at, word: p.word, children: new Map() });
  }
  // What each one's tree had used, now that every `pending` is settled: a child that ends WITH what was waiting under it moves all of that
  // into its parent's `cutime`, so the parent must subtract all of it (a grandchild that ended between its parent's read and its own is in here).
  for (const { p } of [...nodes].reverse()) {
    const k = keyOf(p);
    const children = (book.procs.get(k) as Seen).children;
    let all = p.cpu + p.kids + (book.pending.get(k) ?? 0);
    for (const c of kids.get(p.pid) ?? []) {
      children.set(keyOf(c), whole.get(keyOf(c)) ?? 0);
      all += whole.get(keyOf(c)) ?? 0;
    }
    whole.set(k, all);
  }
  for (const [sk, ms] of alive) {
    const s = rec.stacks.get(sk);
    if (s !== undefined) {
      s.aliveMs += ms;
      s.selfMs += alone.get(sk) ?? 0;
    }
  }
  for (const [k, s] of book.procs)
    if (!present.has(k) && look.at - s.at > LIMITS.forgetMs) {
      book.procs.delete(k);
      book.pending.delete(k);
    }
  return living;
}

/**
 * The stacks of a row: the largest 19 and `other` (what did not fit, and any stack that was already `other`), largest first. A stack ranks by
 * the longer of its CPU and its time alive, so a program that mostly waits (nix) is not lost behind ones that work. Never more CPU than the leader's own.
 */
export function treeOf(stacks: ReadonlyMap<string, Stack>): CallTreeStack[] {
  const weight = (s: Stack): number => Math.max(s.ticks * TICK_MS, s.aliveMs);
  const bigger = (a: Stack, b: Stack): number => weight(b) - weight(a) || b.ticks - a.ticks || b.aliveMs - a.aliveMs;
  const all = [...stacks.values()].filter(s => s.ticks > 0 || s.aliveMs > 0).sort(bigger);
  const isOther = (s: Stack): boolean => stackKey(s.words) === 'other';
  let shown = all;
  if (all.length > LIMITS.row) {
    const head = all.slice(0, LIMITS.row - 1);
    const merged = [...all.slice(LIMITS.row - 1), ...head.filter(isOther)];
    shown = [
      ...head.filter(s => !isOther(s)),
      {
        words: OTHER,
        ticks: merged.reduce((n, s) => n + s.ticks, 0),
        aliveMs: merged.reduce((n, s) => Math.max(n, s.aliveMs), 0),
        selfMs: merged.reduce((n, s) => Math.max(n, s.selfMs), 0),
        pages: merged.reduce((n, s) => Math.max(n, s.pages), 0),
      },
    ].sort(bigger);
  }
  return shown.map(s => ({
    words: s.words,
    cpuMs: s.ticks * TICK_MS,
    seenMs: s.aliveMs,
    selfMs: s.selfMs,
    peakBytes: s.pages === 0 ? null : s.pages * PAGE_BYTES,
  }));
}
