/**
 * ONE CLOCK FOR EVERYTHING THAT WAS TRUE AT THE SAME TIME. Stretches of several ferrets, questions and moves overlap; the clock may count a
 * moment once. So at every moment the first true part of `WISH_PARTS` names it, and where nothing is true nobody was at it. Pure.
 */
import { WISH_LIMITS, WISH_PARTS, type WishPart } from '../../contract/index.ts';

export interface Range {
  readonly from: number;
  readonly to: number;
}
export interface Stretch extends Range {
  readonly part: WishPart;
}

const RANK = new Map(WISH_PARTS.map((part, rank) => [part, rank] as const));

/** `whole` cut into stretches that touch, each named by the first part that is true in it. */
export function oneClock(stretches: readonly Stretch[], whole: Range): readonly Stretch[] {
  if (whole.to <= whole.from) return [];
  const edges: { readonly at: number; readonly rank: number; readonly by: 1 | -1 }[] = [];
  for (const { part, from, to } of stretches) {
    const a = Math.max(from, whole.from);
    const b = Math.min(to, whole.to);
    const rank = RANK.get(part) as number;
    if (b > a) edges.push({ at: a, rank, by: 1 }, { at: b, rank, by: -1 });
  }
  edges.sort((a, b) => a.at - b.at);
  const open = WISH_PARTS.map(() => 0);
  const out: Stretch[] = [];
  let cursor = whole.from;
  const put = (to: number): void => {
    if (to <= cursor) return;
    const rank = open.findIndex(count => count > 0);
    const part = rank === -1 ? 'nobody' : (WISH_PARTS[rank] as WishPart);
    const last = out.at(-1);
    if (last?.part === part) out[out.length - 1] = { ...last, to };
    else out.push({ part, from: cursor, to });
    cursor = to;
  };
  for (const edge of edges) {
    put(edge.at);
    open[edge.rank] = (open[edge.rank] as number) + edge.by;
  }
  put(whole.to);
  return out;
}

/** How long each part took, longest first; they add up to the whole. */
export function totalsOf(clock: readonly Stretch[]): readonly { readonly part: WishPart; readonly ms: number }[] {
  const sums = new Map<WishPart, number>();
  for (const { part, from, to } of clock) sums.set(part, (sums.get(part) ?? 0) + (to - from));
  return [...sums].map(([part, ms]) => ({ part, ms })).sort((a, b) => b.ms - a.ms);
}

/**
 * The clock drawn in at most `pieces` pieces of one length, each named by the part that took most of it. What is thinner than half a piece
 * can be missing from the strip; it is never missing from {@link totalsOf}.
 */
export function stripOf(
  clock: readonly Stretch[],
  whole: Range,
  pieces: number = WISH_LIMITS.strip,
): readonly Stretch[] {
  const length = whole.to - whole.from;
  if (length <= 0) return [];
  if (clock.length <= pieces)
    return clock.map(({ part, from, to }) => ({ part, from: from - whole.from, to: to - whole.from }));
  const out: Stretch[] = [];
  let first = 0;
  for (let piece = 0; piece < pieces; piece += 1) {
    const from = whole.from + Math.round((length * piece) / pieces);
    const to = whole.from + Math.round((length * (piece + 1)) / pieces);
    if (to <= from) continue;
    const held = new Map<WishPart, number>();
    while ((clock[first] as Stretch).to <= from) first += 1;
    for (let index = first; index < clock.length && (clock[index] as Stretch).from < to; index += 1) {
      const stretch = clock[index] as Stretch;
      const ms = Math.min(stretch.to, to) - Math.max(stretch.from, from);
      held.set(stretch.part, (held.get(stretch.part) ?? 0) + ms);
    }
    const [part] = [...held].sort((a, b) => b[1] - a[1])[0] as [WishPart, number];
    const last = out.at(-1);
    if (last?.part === part) out[out.length - 1] = { ...last, to: to - whole.from };
    else out.push({ part, from: from - whole.from, to: to - whole.from });
  }
  return out;
}

/** Ranges in order and apart: those that touch or overlap are one. */
export function joinRanges(ranges: readonly Range[]): readonly Range[] {
  const out: Range[] = [];
  for (const range of [...ranges].filter(({ from, to }) => to > from).sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last !== undefined && range.from <= last.to)
      out[out.length - 1] = { from: last.from, to: Math.max(last.to, range.to) };
    else out.push({ from: range.from, to: range.to });
  }
  return out;
}

/** Every place where one of `a` and one of `b` are true together, in order. Both are in order and each is apart: one walk over both. */
export function crossed<A extends Range, B extends Range>(
  a: readonly A[],
  b: readonly B[],
): readonly (Range & { readonly a: A; readonly b: B })[] {
  const out: (Range & { readonly a: A; readonly b: B })[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i] as A;
    const right = b[j] as B;
    const from = Math.max(left.from, right.from);
    const to = Math.min(left.to, right.to);
    if (to > from) out.push({ from, to, a: left, b: right });
    if (left.to <= right.to) i += 1;
    else j += 1;
  }
  return out;
}

/** The parts of `ranges` (in order, apart) that lie inside `inside` (in order, apart). */
export const overlapOf = (ranges: readonly Range[], inside: readonly Range[]): readonly Range[] =>
  crossed(ranges, inside).map(({ from, to }) => ({ from, to }));
