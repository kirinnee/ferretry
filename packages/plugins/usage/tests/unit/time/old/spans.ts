import type { TimeCommandSchema, TimeKind } from '../../../../contract/index.ts';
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
