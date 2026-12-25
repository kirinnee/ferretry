import { normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import { mostMendableWhy } from './call-cost.ts';
import {
  type CallContribution,
  type FerretFold,
  KEPT_WINDOW_KEYS,
  type TurnDraft,
  WINDOW_BUCKET_MS,
  WINDOW_SPAN_MS,
  windowFloor,
} from './fold-state.ts';

/**
 * Exact request records are kept only for the newest requests (about 115 at some 565 bytes): a request's lines are always next
 * to each other (measured: 0 other requests between two lines of one request in 50,967 repeats), so older records are waste.
 * Past the cap the OLDEST records are forgotten, never the money.
 */
export const CANONICAL_BYTES = 64 * 1024;
/** What an empty index weighs (its two brackets): the smallest `canonicalBytes` there is. */
const EMPTY_BYTES = 2;
/**
 * A pass that has to forget goes down to this share of the cap, not just under it: one batch frees about a quarter of the cap
 * (some 29 requests), so forgetting is a batch every few dozen requests and each record is looked at once.
 */
const FORGET_DOWN_TO_BYTES = Math.floor((CANONICAL_BYTES * 3) / 4);

const encodedSize = (id: string, call: CallContribution): number =>
  new TextEncoder().encode(JSON.stringify([id, call])).byteLength + 1;

/**
 * Forgets records from the front of the index (insertion order is reading order) until `bytes`, the size the index will have
 * with the record being written, is down to {@link FORGET_DOWN_TO_BYTES}; never the record at `keep`. Only the record goes: its
 * money, turn, totals and window cell stay where they were counted. Returns the bytes freed.
 *
 * What a forgotten record can no longer do: be replaced. A repeated line of a forgotten request is counted as a new request, so it
 * counts twice. Measured on 158 real conversations (67,811 requests, 50,967 repeated lines) a request's lines are always
 * consecutive, never one other request between two of them, so a repeat of a request this old (about 85 or more requests back)
 * never happened. It is a declared gap, not a certainty, and nothing marks the fold when it does (docs/insights-query.md).
 */
function forgetOldest(fold: FerretFold, keep: string, bytes: number): number {
  let freed = 0;
  let forgotten = 0;
  for (const key of Object.keys(fold.requests)) {
    if (bytes - freed <= FORGET_DOWN_TO_BYTES) break;
    if (key === keep) continue;
    const old = fold.requests[key];
    if (old === undefined) continue;
    freed += encodedSize(key, old);
    // An unreadable request is what makes a fold partial; once its record is gone the fold has to say so by itself.
    if (old.uncertain) fold.incompleteUsage = true;
    delete fold.requests[key];
    forgotten += 1;
  }
  fold.forgottenRequests += forgotten;
  return freed;
}

/**
 * Stores the latest complete contribution of a named request, including after its turn row has fallen out of view. Past the cap
 * the oldest records are forgotten (see {@link forgetOldest}); only one record bigger than the cap by itself still overflows.
 */
export function rememberCall(fold: FerretFold, id: string | undefined, call: CallContribution): boolean {
  if (id === undefined) return true;
  const key = `request:${id}`;
  const previous = fold.requests[key];
  const size = encodedSize(key, call);
  let bytes = fold.canonicalBytes + size - (previous === undefined ? 0 : encodedSize(key, previous));
  if (bytes > CANONICAL_BYTES) {
    if (EMPTY_BYTES + size > CANONICAL_BYTES) {
      fold.accountingOverflow = true;
      return false;
    }
    bytes -= forgetOldest(fold, key, bytes);
  }
  fold.canonicalBytes = bytes;
  fold.requests[key] = call;
  return true;
}

/**
 * Whether a repeated line of a request changes nothing the context curve, the peak and the misses are built from: tokens in,
 * cache read and write (and its 1 h part), model, window and context, plus the rules that read them. Every real repeat is this
 * (only the output grows), so it skips rebuilding the curve from every kept record.
 */
export const sameContextSide = (a: CallContribution, b: CallContribution): boolean =>
  a.input === b.input &&
  a.cacheRead === b.cacheRead &&
  a.cacheWrite === b.cacheWrite &&
  a.cacheWrite1h === b.cacheWrite1h &&
  a.model === b.model &&
  a.window === b.window &&
  a.context === b.context &&
  a.cachePolicy === b.cachePolicy &&
  a.writeKnown === b.writeKnown &&
  a.history === b.history &&
  (a.uncertain ?? false) === (b.uncertain ?? false);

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
  figures.costWhy = mostMendableWhy(Object.keys(figures.priceReasons).map(key => key.slice('reason:'.length)));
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
function pruneWindows(fold: FerretFold, latestAt: number, nowMs?: number): void {
  const bucketOf = (key: string): number => Number(key.slice(0, key.indexOf('|')));
  // A line dated after now (a clock that is wrong, or a ferret that wrote one) must not drag the week's edge past the real week:
  // everything before it would be forgotten and the ferret would read as free. Its own cell stays, and the meter says 'at least'.
  const seen = Math.max(fold.lastAt ?? 0, latestAt);
  const newest = nowMs === undefined ? seen : Math.min(seen, nowMs + WINDOW_BUCKET_MS);
  const floor = windowFloor(newest, WINDOW_SPAN_MS);
  const keys = Object.keys(fold.windows).sort((a, b) => bucketOf(a) - bucketOf(b));
  for (const key of keys) if (bucketOf(key) < floor) delete fold.windows[key];
  // Cells dated after now go first at the cap: a ferret that writes many of them must not push the real ones out.
  const ahead = (key: string): boolean => bucketOf(key) > newest;
  const kept = Object.keys(fold.windows).sort(
    (a, b) => Number(ahead(b)) - Number(ahead(a)) || bucketOf(a) - bucketOf(b),
  );
  for (const key of kept.slice(0, Math.max(0, kept.length - KEPT_WINDOW_KEYS))) {
    delete fold.windows[key];
    // A cell from the future was never real money of the week: dropping it loses nothing.
    if (ahead(key)) continue;
    fold.windowsEvictedThrough = Math.max(fold.windowsEvictedThrough ?? bucketOf(key), bucketOf(key));
  }
}

/** Reverses the old request exactly before applying its replacement: decreases and missing prices are authoritative too. */
export function accountCall(
  fold: FerretFold,
  next: CallContribution,
  previous?: CallContribution,
  nowMs?: number,
): void {
  const turn = fold.turns.find(row => row.n === next.turn);
  if (previous !== undefined) {
    apply(fold.totals, previous, -1);
    if (turn !== undefined) apply(turn, previous, -1);
  }
  apply(fold.totals, next, 1);
  if (turn !== undefined) apply(turn, next, 1);
  if (previous !== undefined) applyWindow(fold, previous, -1);
  if (applyWindow(fold, next, 1)) pruneWindows(fold, next.at, nowMs);
  for (const key of ['fixed', 'fileReads', 'toolResults', 'messages'] as const)
    fold.sources[key] +=
      (next.history || next.uncertain ? 0 : next.sources[key]) -
      (previous?.history === false && !previous.uncertain ? previous.sources[key] : 0);
}
