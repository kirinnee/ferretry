/**
 * What a read adds to a stored row: why it has no cost, and what its tokens would cost today.
 *
 * Neither is stored. The first is derived from two columns the row already keeps (its transcript
 * refusal and its pricing snapshot); the second depends on the catalog as it is NOW, which is the
 * point of it — the stored cost is what the rate in force when the session ran made it cost, and this
 * is the same tokens at the rates a person would be charged today.
 *
 * Pure.
 */
import {
  type AnalyticsCostFloor,
  type AnalyticsRawSession,
  noListPriceGap,
  normalizeAnalyticsModelIdentity,
} from '../../../contract/index.ts';
import { type AnalyticsPricingRate, snapshotAnalyticsUsagePricing } from './pricing.ts';
import {
  type AnalyticsStoredSession,
  isCurrentRulesSignature,
  isFloorSignature,
  lacksTokensSignature,
} from './store.ts';

/** Why a session has no cost, or null when it has one. A reason, never a guess: 'unknown' says none survived. */
export function costGapOf(stored: AnalyticsStoredSession): string | null {
  if (stored.raw.equivalentApiCostUsdMicros !== null) return null;
  if (stored.usageRefusal !== null) return stored.usageRefusal;
  if (stored.pricing?.kind === 'unpriced') return stored.pricing.reason;
  return 'unknown';
}

/**
 * The session's tokens at the catalog's rate in force at `now`, or null when the tokens, the model or
 * a current rate for it is not known. Null is not zero: an unpriced session is not a free one.
 */
export function currentRateCost(
  raw: AnalyticsRawSession,
  catalog: readonly AnalyticsPricingRate[] | undefined,
  now: string,
): number | null {
  if (catalog === undefined || raw.tokens === null) return null;
  const snapshot = snapshotAnalyticsUsagePricing(usageAt(raw, now), catalog);
  return snapshot.kind === 'priced' ? snapshot.equivalentApiCostUsdMicros : null;
}

/** The row's tokens as a usage record that starts at `at`: what a price in force at `at` would charge for them. */
function usageAt(raw: AnalyticsRawSession, at: string) {
  return {
    pricingModel: raw.pricingModel,
    createdAt: at,
    inputTokens: raw.inputTokens,
    cachedInputTokens: raw.cachedInputTokens,
    cacheWriteInputTokens: raw.cacheWriteInputTokens,
    cacheWrite5mInputTokens: raw.cacheWrite5mInputTokens,
    cacheWrite1hInputTokens: raw.cacheWrite1hInputTokens,
    outputTokens: raw.outputTokens,
    reasoningTokens: raw.reasoningTokens,
  };
}

const instantOf = (value: string | null): number | null => {
  const at = value === null ? Number.NaN : Date.parse(value);
  return Number.isFinite(at) ? at : null;
};

/**
 * A session is priced once, whole, at the rate in force the day it began, from the totals of its tokens. Two things the totals cannot
 * see make that figure too low, so it says so instead: a request that went over the model's long-prompt size (the whole request costs
 * more there; no total tells one request from many), and a price that changed while the session ran (some of its tokens were charged at
 * the new price). Only a session that ENDED is judged here; a running one is priced request by request.
 *
 * The figure that stands is a FLOOR and the reason says why. A price that FELL during the session would make the start price too
 * high, so the lowest price in force during the session stands (the real cost is never under it). Null: nothing is in doubt, or
 * nothing can be said (no tokens, no price, no catalog). Pure.
 */
export function costFloorOf(
  stored: AnalyticsStoredSession,
  catalog: readonly AnalyticsPricingRate[] | undefined,
): { readonly reason: AnalyticsCostFloor; readonly usdMicros: number } | null {
  const { raw, pricing } = stored;
  if (catalog === undefined || pricing?.kind !== 'priced' || raw.equivalentApiCostUsdMicros === null) return null;
  const started = instantOf(raw.createdAt);
  const ended = instantOf(stored.finishedAt);
  if (started === null || ended === null) return null;
  const modelId = pricing.identity.modelId;
  const entries = catalog.filter(entry => normalizeAnalyticsModelIdentity(entry.modelId)?.modelId === modelId);
  const startRate = entries.find(entry => entry.pricingKey === pricing.rate.pricingKey);
  // The prices that came into force while the session ran, each one priced at the instant it began.
  const later = entries.filter(entry => {
    const from = instantOf(entry.validFrom);
    return (
      from !== null &&
      from > started &&
      from <= ended &&
      JSON.stringify(entry.rates) !== JSON.stringify(startRate?.rates ?? entry.rates)
    );
  });
  const costs = later.flatMap(entry => {
    const snapshot = snapshotAnalyticsUsagePricing(usageAt(raw, entry.validFrom), catalog);
    return snapshot.kind === 'priced' ? [snapshot.equivalentApiCostUsdMicros] : [];
  });
  const usdMicros = Math.min(raw.equivalentApiCostUsdMicros, ...costs);
  if (later.length > 0) return { reason: 'price_changed', usdMicros };
  // A request over the long-prompt size can only exist when the prompts of the whole session add up to it.
  const prompts = (raw.inputTokens ?? 0) + (raw.cachedInputTokens ?? 0) + (raw.cacheWriteInputTokens ?? 0);
  const overSize =
    startRate?.source.kind === 'model_catalog' &&
    startRate.source.longContext !== undefined &&
    prompts > startRate.source.longContext.aboveInputTokens;
  return overSize ? { reason: 'long_prompt', usdMicros } : null;
}

/**
 * "No list price" with the maker's own reason when its catalog gave one (`noPrice`: "Runs on your own computer"), so a missing price
 * reads as the fact it is and never as a zero or a mystery. Any other gap, and a model with no stated reason, is left as it is.
 */
export function costGapWithReason(
  gap: string | null,
  raw: AnalyticsRawSession,
  noPrice: ReadonlyMap<string, string> | undefined,
): string | null {
  if (gap !== 'unknown_pricing_model' || raw.pricingModel === null || noPrice === undefined) return gap;
  const why = noPrice.get(normalizeAnalyticsModelIdentity(raw.pricingModel)?.modelId ?? raw.pricingModel);
  return why === undefined ? gap : noListPriceGap(raw.pricingModel, why);
}

/** The wire row for a stored one: the stored figures, plus the gap and today's cost. */
export function withCostEvidence(
  stored: AnalyticsStoredSession,
  catalog: readonly AnalyticsPricingRate[] | undefined,
  now: string,
  noPrice?: ReadonlyMap<string, string>,
): AnalyticsRawSession {
  const floor = costFloorOf(stored, catalog);
  return {
    ...stored.raw,
    ...(floor === null ? {} : { equivalentApiCostUsdMicros: floor.usdMicros, costFloor: floor.reason }),
    costGap: costGapWithReason(costGapOf(stored), stored.raw, noPrice),
    // A proven total built under the old rules is flagged, so no answer adds it up as right without saying so.
    ...(stored.usageRefusal === null && !isCurrentRulesSignature(stored.signature) ? { countedOldWay: true } : {}),
    // A row whose figures are a floor says "at least": its tokens and its known dollars stand, and no total is shown as exact.
    ...(stored.usageRefusal === null && isFloorSignature(stored.signature) ? { atLeast: true } : {}),
    ...(stored.usageRefusal === null && lacksTokensSignature(stored.signature) ? { lacksTokens: true } : {}),
    ...(stored.pricing?.kind === 'unpriced' && stored.pricing.identity !== null
      ? { unpricedModel: stored.pricing.identity.modelId }
      : {}),
    equivalentApiCostCurrentUsdMicros: currentRateCost(stored.raw, catalog, now),
  };
}
