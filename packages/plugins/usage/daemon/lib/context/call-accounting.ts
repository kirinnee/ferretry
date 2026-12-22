import { normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import {
  type CallContribution,
  type FerretFold,
  KEPT_WINDOW_KEYS,
  type TurnDraft,
  WINDOW_BUCKET_MS,
  WINDOW_SPAN_MS,
  windowFloor,
} from './fold-state.ts';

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
  'calls' | 'inCache' | 'inNew' | 'out' | 'costMicros' | 'parts' | 'unpricedCalls' | 'costWhy' | 'priceReasons'
> & { inWrite?: number };

function apply(figures: Figures, call: CallContribution, sign: 1 | -1): void {
  if (call.history || call.uncertain) return;
  figures.calls += sign;
  figures.inCache += sign * call.cacheRead;
  figures.inNew += sign * (call.input + call.cacheWrite);
  // Only a fold that has counted the writes from its start keeps counting them; one kept before the field stays unknown.
  if (figures.inWrite !== undefined) figures.inWrite += sign * call.cacheWrite;
  figures.out += sign * call.output;
  figures.costMicros += sign * (call.costMicros ?? 0);
  if (call.parts !== undefined) {
    figures.parts.cached += sign * call.parts.cached;
    figures.parts.rebuilt += sign * (call.rebuilt === true ? call.parts.written : 0);
    figures.parts.fresh += sign * (call.parts.fresh + (call.rebuilt === true ? 0 : call.parts.written));
    figures.parts.output += sign * call.parts.output;
  }
  if (call.costMicros === undefined) {
    figures.unpricedCalls += sign;
    const key = `reason:${call.costWhy ?? 'unknown'}`;
    const count = (figures.priceReasons[key] ?? 0) + sign;
    if (count === 0) delete figures.priceReasons[key];
    else figures.priceReasons[key] = count;
  }
  figures.costWhy = Object.keys(figures.priceReasons)[0]?.slice('reason:'.length);
}

/** The cell a call is kept in: its 15-minute bucket, the login it ran on and its model (comparable identity, or a fixed word for none). */
const UNNAMED_MODEL = '(no model named)';
const windowKey = (call: CallContribution): string =>
  `${String(Math.floor(call.at / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS)}|${call.login}|${normalizeAnalyticsModelIdentity(call.model)?.modelId ?? UNNAMED_MODEL}`;

/**
 * Adds (or takes back) one call in its bucket; a call with no readable time is in the totals but in no window. Returns
 * whether it opened a bucket (the only time the buckets are looked over again: a call is O(1), a new bucket is rare).
 */
function applyWindow(fold: FerretFold, call: CallContribution, sign: 1 | -1): boolean {
  if (call.history || call.uncertain || !Number.isFinite(call.at)) return false;
  const key = windowKey(call);
  const existing = fold.windows[key];
  // A call whose bucket aged out is not brought back to take it away again.
  if (sign === -1 && existing === undefined) return false;
  const cell = existing ?? { calls: 0, micros: 0, unpricedCalls: 0 };
  cell.calls += sign;
  cell.micros += sign * (call.costMicros ?? 0);
  if (call.costMicros === undefined) cell.unpricedCalls += sign;
  if (cell.calls === 0 && cell.micros === 0 && cell.unpricedCalls === 0) delete fold.windows[key];
  else fold.windows[key] = cell;
  return existing === undefined && sign === 1;
}

/**
 * Keeps a week of buckets, and at most KEPT_WINDOW_KEYS cells (the oldest go first, and the fold says so). The week's edge is
 * `windowFloor`, the very rule the reader sums with, taken at the newest instant seen: a reader's "now" is never earlier, so
 * a cell it could still count is never dropped here.
 */
function pruneWindows(fold: FerretFold, latestAt: number): void {
  const bucketOf = (key: string): number => Number(key.slice(0, key.indexOf('|')));
  const newest = Math.max(fold.lastAt ?? 0, latestAt);
  const floor = windowFloor(newest, WINDOW_SPAN_MS);
  const keys = Object.keys(fold.windows).sort((a, b) => bucketOf(a) - bucketOf(b));
  for (const key of keys) if (bucketOf(key) < floor) delete fold.windows[key];
  const kept = Object.keys(fold.windows).sort((a, b) => bucketOf(a) - bucketOf(b));
  for (const key of kept.slice(0, Math.max(0, kept.length - KEPT_WINDOW_KEYS))) {
    delete fold.windows[key];
    fold.windowsEvictedThrough = Math.max(fold.windowsEvictedThrough ?? bucketOf(key), bucketOf(key));
  }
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
  if (previous !== undefined) applyWindow(fold, previous, -1);
  if (applyWindow(fold, next, 1)) pruneWindows(fold, next.at);
  for (const key of ['fixed', 'fileReads', 'toolResults', 'messages'] as const)
    fold.sources[key] +=
      (next.history || next.uncertain ? 0 : next.sources[key]) -
      (previous?.history === false && !previous.uncertain ? previous.sources[key] : 0);
}
