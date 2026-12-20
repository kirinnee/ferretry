import type { CallContribution, FerretFold, TurnDraft } from './fold-state.ts';

/** Exact request identities may consume half the per-fold memory budget. Exceeding it refuses money, never evicts an id. */
export const CANONICAL_BYTES = 512 * 1024;

const encodedSize = (id: string, call: CallContribution): number =>
  new TextEncoder().encode(JSON.stringify([id, call])).byteLength + 1;

/** Stores the latest complete contribution of a named request, including after its turn row has fallen out of view. */
export function rememberCall(fold: FerretFold, id: string | undefined, call: CallContribution): boolean {
  if (id === undefined) return true;
  const key = `request:${id}`;
  const previous = fold.requests[key];
  const bytes =
    fold.canonicalBytes + encodedSize(key, call) - (previous === undefined ? 0 : encodedSize(key, previous));
  if (bytes > CANONICAL_BYTES) {
    fold.accountingOverflow = true;
    return false;
  }
  fold.canonicalBytes = bytes;
  fold.requests[key] = call;
  return true;
}

/** No request id, including an object member's spelling, can alter the index's prototype. */
export const previousCall = (fold: FerretFold, id: string | undefined): CallContribution | undefined =>
  id === undefined ? undefined : fold.requests[`request:${id}`];

type Figures = Pick<
  TurnDraft,
  'calls' | 'inCache' | 'inNew' | 'out' | 'costMicros' | 'unpricedCalls' | 'costWhy' | 'priceReasons'
>;

function apply(figures: Figures, call: CallContribution, sign: 1 | -1): void {
  if (call.history || call.uncertain) return;
  figures.calls += sign;
  figures.inCache += sign * call.cacheRead;
  figures.inNew += sign * (call.input + call.cacheWrite);
  figures.out += sign * call.output;
  figures.costMicros += sign * (call.costMicros ?? 0);
  if (call.costMicros === undefined) {
    figures.unpricedCalls += sign;
    const key = `reason:${call.costWhy ?? 'unknown'}`;
    const count = (figures.priceReasons[key] ?? 0) + sign;
    if (count === 0) delete figures.priceReasons[key];
    else figures.priceReasons[key] = count;
  }
  figures.costWhy = Object.keys(figures.priceReasons)[0]?.slice('reason:'.length);
}

/** Reverses the old request exactly before applying its replacement: decreases and missing prices are authoritative too. */
export function accountCall(fold: FerretFold, next: CallContribution, previous?: CallContribution): void {
  const turn = fold.turns.find(row => row.n === next.turn);
  if (previous !== undefined) {
    apply(fold.totals, previous, -1);
    if (turn !== undefined) apply(turn, previous, -1);
  }
  apply(fold.totals, next, 1);
  if (turn !== undefined) apply(turn, next, 1);
  for (const key of ['fixed', 'fileReads', 'toolResults', 'messages'] as const)
    fold.sources[key] +=
      (next.history || next.uncertain ? 0 : next.sources[key]) -
      (previous?.history === false && !previous.uncertain ? previous.sources[key] : 0);
}
