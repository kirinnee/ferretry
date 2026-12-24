import type { TimeCommandSchema, TimeKind } from '../../../contract/index.ts';
import type { z } from 'zod';

/**
 * A stretch of one ferret's time, in milliseconds since the epoch while it is being folded (the answer turns them into offsets).
 * `id` names what the stretch belongs to (one call, one request, one kind of gap) so a continuing stretch extends the last span
 * instead of opening a new one; it never leaves.
 */
export interface Span {
  kind: TimeKind;
  waiting: boolean;
  from: number;
  to: number;
  id?: string;
  turn?: number;
  tool?: string;
  target?: string;
  command?: z.infer<typeof TimeCommandSchema>;
  failed?: true;
  /** How many failed commands a folded span holds (set by {@link joined}); a span that failed on its own counts one. */
  failures?: number;
  folded?: number;
  offset?: number;
}

/** How many failures a span stands for. */
export const failuresOf = (span: Pick<Span, 'failed' | 'failures'>): number =>
  span.failures ?? (span.failed === true ? 1 : 0);

/** The kinds a ferret that does nothing itself is waiting in. A foreground call waits in these too, or works. */
const WAITING_KINDS: ReadonlySet<TimeKind> = new Set<TimeKind>(['ci', 'sleep', 'ferret', 'you', 'idle', 'none']);
export const isWaitingKind = (kind: TimeKind): boolean => WAITING_KINDS.has(kind);

/** The most spans a fold keeps, and what it is cut back to when it passes that. */
export const MAX_SPANS = 6_000;
const SPANS_AFTER_CUT = 5_000;

const width = (span: Span): number => span.to - span.from;
const sameKind = (a: Span, b: Span): boolean => a.kind === b.kind && a.waiting === b.waiting;

/**
 * Two neighbours as one span that says how many it stands for. It keeps the kind of the longer; the tool of neither. A failure is
 * never lost: the joined span holds the number of failures of both (TIME-JOINED-DROPS-FAILED).
 */
function joined(a: Span, b: Span): Span {
  const longer = width(a) >= width(b) ? a : b;
  const failures = failuresOf(a) + failuresOf(b);
  return {
    kind: longer.kind,
    waiting: longer.waiting,
    from: a.from,
    to: b.to,
    folded: (a.folded ?? 1) + (b.folded ?? 1),
    ...(failures === 0 ? {} : { failed: true as const, failures }),
  };
}

/** The sort key of a pair that may join: a pair of two kinds, then its width, then its place. */
type PairKey = readonly [unlike: number, size: number, index: number];

const keyBefore = (a: PairKey, b: PairKey): boolean =>
  a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])));

/**
 * What one round of {@link foldSpans} did with the pair that holds the NEWEST span, the only one whose key moves while that span
 * grows: the span before it, where it sorted (the pairs just before and after it), and whether it was joined. Every other pair keeps
 * its key, so while the newest span's pair stays between the same two neighbours the round picks exactly the same pairs.
 */
export interface Round {
  readonly left: Span;
  /** The pair was a candidate at all (strict folds skip a waiting span next to a working one). */
  readonly eligible: boolean;
  readonly picked: boolean;
  readonly index: number;
  readonly low: PairKey | undefined;
  readonly high: PairKey | undefined;
}

/**
 * The newest span of a fold again, after it grew, as the rounds that were recorded would have made it: the span itself, or the one it
 * was joined into by the last round. `undefined` when any round would now have ordered its pair differently (then fold again).
 */
export function replayEnd(rounds: readonly Round[], strict: boolean, end: Span): Span | undefined {
  let newest = end;
  for (const round of rounds) {
    const { left } = round;
    const eligible = !strict || left.waiting === newest.waiting;
    if (eligible !== round.eligible) return undefined;
    if (eligible) {
      const key: PairKey = [sameKind(left, newest) ? 0 : 1, width(left) + width(newest), round.index];
      if (round.low !== undefined && !keyBefore(round.low, key)) return undefined;
      if (round.high !== undefined && !keyBefore(key, round.high)) return undefined;
    }
    if (round.picked) newest = joined(left, newest);
  }
  return newest;
}

/**
 * Folds neighbours until every span is at least `minWidth` wide where a neighbour of its own kind allows it, then until at most
 * `cap` remain. A pair of one kind is always merged before a pair of two; the totals live apart and never change, so folding
 * only changes how the timeline is drawn. Pure; spans are contiguous, so any two neighbours touch.
 */
export function foldSpans(
  spans: readonly Span[],
  minWidth: number,
  cap: number,
  keepLast: boolean,
  /** Never join a waiting span with a working one: past the cap rather than that (Pack's lanes). */
  strict = false,
  /** Filled with what each round did with the newest span's pair (see {@link Round}); only for a fold that keeps no span apart. */
  rounds?: Round[],
): Span[] {
  const out: Span[] = [];
  for (const [index, span] of spans.entries()) {
    const last = out.at(-1);
    const protectedSpan = keepLast && index === spans.length - 1;
    if (
      last !== undefined &&
      !protectedSpan &&
      sameKind(last, span) &&
      (width(last) < minWidth || width(span) < minWidth)
    )
      out[out.length - 1] = joined(last, span);
    else out.push(span);
  }
  let current = out;
  while (current.length > cap) {
    // The pairs that may join, cheapest first: a pair of one kind before a pair of two, then the smaller, then the earlier. The
    // two numbers per pair live in typed arrays, so ordering thousands of them allocates nothing.
    const count = current.length;
    const last = Math.max(0, keepLast ? count - 2 : count - 1);
    const unlike = new Uint8Array(last);
    const size = new Float64Array(last);
    const order: number[] = [];
    for (let index = 0; index < last; index += 1) {
      const span = current[index] as Span;
      const next = current[index + 1] as Span;
      if (strict && span.waiting !== next.waiting) continue;
      unlike[index] = sameKind(span, next) ? 0 : 1;
      size[index] = width(span) + width(next);
      order.push(index);
    }
    order.sort(
      (a, b) => (unlike[a] as number) - (unlike[b] as number) || (size[a] as number) - (size[b] as number) || a - b,
    );
    const merge = new Uint8Array(count + 1);
    let merged = 0;
    let excess = count - cap;
    for (const index of order) {
      if (excess <= 0) break;
      if (merge[index - 1] === 1 || merge[index + 1] === 1) continue;
      merge[index] = 1;
      merged += 1;
      excess -= 1;
    }
    if (rounds !== undefined && !keepLast && count >= 2) {
      const at = count - 2;
      const eligible = !strict || (current[at] as Span).waiting === (current[count - 1] as Span).waiting;
      const place = eligible ? order.indexOf(at) : -1;
      const keyAt = (index: number): PairKey => [unlike[index] as number, size[index] as number, index];
      rounds.push({
        left: current[at] as Span,
        eligible,
        picked: merge[at] === 1,
        index: at,
        low: place > 0 ? keyAt(order[place - 1] as number) : undefined,
        high: place >= 0 && place < order.length - 1 ? keyAt(order[place + 1] as number) : undefined,
      });
    }
    if (merged === 0) break;
    const next: Span[] = [];
    for (let at = 0; at < count; at += 1) {
      const span = current[at] as Span;
      if (merge[at] === 1) {
        next.push(joined(span, current[at + 1] as Span));
        at += 1;
      } else next.push(span);
    }
    current = next;
  }
  return current;
}

/** Brings a fold's own spans back under {@link MAX_SPANS}; the newest span stays open. */
export function boundSpans(spans: Span[]): Span[] {
  return spans.length <= MAX_SPANS ? spans : foldSpans(spans, 0, SPANS_AFTER_CUT, true);
}

/** A lane folded to its pieces, with what is needed to fold it again cheaply when only its newest span grew. */
export interface LaneFold {
  readonly spans: readonly Span[];
  /** What it was folded from: how many spans, the one before the newest, and the newest. */
  readonly length: number;
  readonly before: Span | undefined;
  readonly end: Span;
  readonly strict: readonly Round[];
  /** The rounds of the second fold, when the strict one left more than `cap`. */
  readonly loose: readonly Round[] | undefined;
}

const sameSpan = (a: Span | undefined, b: Span | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.kind === b.kind &&
    a.waiting === b.waiting &&
    a.from === b.from &&
    a.to === b.to &&
    a.id === b.id &&
    a.folded === b.folded &&
    a.failures === b.failures &&
    a.failed === b.failed);

/** Folds strictly first (waiting is never joined with working); what is still over `cap` is folded as Time folds: the longest kind wins, failures are kept. */
export function foldLane(spans: readonly Span[], cap: number): LaneFold | undefined {
  const end = spans.at(-1);
  if (end === undefined) return undefined;
  const strict: Round[] = [];
  const first = foldSpans(spans, 0, cap, false, true, strict);
  const loose: Round[] | undefined = first.length <= cap ? undefined : [];
  return {
    spans: loose === undefined ? first : foldSpans(first, 0, cap, false, false, loose),
    length: spans.length,
    before: spans.at(-2),
    end,
    strict,
    loose,
  };
}

/** How many spans there are, the one before the newest and the newest: all {@link refoldLane} looks at. */
export const newestOf = (spans: readonly Span[]) => ({ length: spans.length, before: spans.at(-2), end: spans.at(-1) });

/**
 * The same lane folded again, when its spans are those it was folded from except that the newest one grew (`now`: how many there
 * are, the one before the newest, and the newest). `undefined` when that is not provably the same: then fold every span again.
 *
 * WHY THE BYTES ARE THE SAME. A round joins neighbours cheapest first (sort every pair by its key, take pairs from the front, skip
 * one that touches a pair already taken). Only ONE pair holds the newest span, so when that span grows only that pair's key moves;
 * every other key, and so every choice that does not depend on that pair, stays. The recorded round says which two pairs sat just
 * before and after it in the sorted order: while its new key still falls between the same two, the sorted list is the same list
 * with that one pair a little different, so the same pairs are taken in the same order and the same spans are joined. The only
 * spans that differ are the ones that contain the newest span, and those are made again here with the same `joined` (the longer
 * kind wins, so the kind can change: it is read again from the new widths, and the replay says no if it flips a pair between
 * candidate and not). Anything else (a new place in the order, a flipped kind, other spans before it) is not guessed: fold again.
 */
export function refoldLane(
  from: LaneFold,
  now: { readonly length: number; readonly before: Span | undefined; readonly end: Span | undefined },
): LaneFold | undefined {
  const { end } = now;
  if (
    end === undefined ||
    from.length !== now.length ||
    !sameSpan(from.before, now.before) ||
    end.kind !== from.end.kind ||
    end.waiting !== from.end.waiting ||
    end.from !== from.end.from ||
    end.to < end.from
  )
    return undefined;
  const first = replayEnd(from.strict, true, end);
  const newest = first === undefined || from.loose === undefined ? first : replayEnd(from.loose, false, first);
  return newest === undefined ? undefined : { ...from, spans: [...from.spans.slice(0, -1), newest], end };
}
