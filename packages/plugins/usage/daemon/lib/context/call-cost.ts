import { type AnalyticsPricingRate, normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import { analyticsCatalogAliasGroups } from '../analytics/pricing.ts';

/** One model request's figures as priced: `input` is UNCACHED input, cache reads and writes are counted apart. */
export interface PricedCall {
  readonly model: string | undefined;
  readonly at: number;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite5m: number | undefined;
  readonly cacheWrite1h: number | undefined;
  readonly output: number;
  readonly reasoning: number | undefined;
}

export type CallPrice = { readonly micros: number } | { readonly why: string };

const MILLION = 1_000_000n;

/** The rate in force for a model at an instant: the newest window that holds it. */
function rateFor(
  modelId: string,
  at: number,
  catalog: readonly AnalyticsPricingRate[],
): AnalyticsPricingRate | undefined {
  return catalog
    .filter(entry => normalizeAnalyticsModelIdentity(entry.modelId)?.modelId === modelId)
    .filter(
      entry =>
        Date.parse(entry.validFrom) <= at && (entry.validThrough === null || at <= Date.parse(entry.validThrough)),
    )
    .sort((left, right) => Date.parse(right.validFrom) - Date.parse(left.validFrom))[0];
}

/**
 * The rates a request of this size is charged: a catalog price that states a long-context tier prices the WHOLE request at it
 * once the request's input (new, cache read and cache write together) is above the tier's size; every other request, and every
 * model with no tier, pays the one price.
 */
function ratesForSize(
  rate: AnalyticsPricingRate,
  inputTokens: number,
): { readonly rates: AnalyticsPricingRate['rates'] } {
  const tier = rate.source.kind === 'model_catalog' ? rate.source.longContext : undefined;
  return tier !== undefined && inputTokens > tier.aboveInputTokens ? { rates: tier.rates } : rate;
}

/**
 * What one request cost at the catalog's list prices, in whole USD micros, or the sentence saying why it has no price.
 * Written for the meaning every harness now reports (`input` is uncached): each part is multiplied by its own rate, so
 * the cache never counts twice. The rates are per million tokens.
 */
export function priceCall(call: PricedCall, catalog: readonly AnalyticsPricingRate[]): CallPrice {
  if (!Number.isFinite(call.at)) return { why: 'the request has no readable timestamp for price selection' };
  const identity = normalizeAnalyticsModelIdentity(call.model, analyticsCatalogAliasGroups(catalog));
  if (identity === null) return { why: 'the transcript names no model for this call' };
  const rate = rateFor(identity.modelId, call.at, catalog);
  if (rate === undefined) return { why: `no price for ${identity.modelId} in the rate catalog at that time` };
  const { rates } = ratesForSize(rate, call.input + call.cacheRead + call.cacheWrite);
  let numerator =
    BigInt(call.input) * BigInt(rates.input) +
    BigInt(call.cacheRead) * BigInt(rates.cachedInput) +
    BigInt(call.output - (call.reasoning ?? 0)) * BigInt(rates.output);
  if ((call.reasoning ?? 0) > 0) {
    if (rates.reasoning === null) return { why: `the catalog has no reasoning price for ${identity.modelId}` };
    numerator += BigInt(call.reasoning ?? 0) * BigInt(rates.reasoning);
  }
  if (call.cacheWrite > 0) {
    if (rate.provider === 'anthropic') {
      const { cacheWrite5m, cacheWrite1h } = call;
      if (cacheWrite5m === undefined || cacheWrite1h === undefined || cacheWrite5m + cacheWrite1h !== call.cacheWrite)
        return { why: 'the transcript does not split this call’s cache write into 5-minute and 1-hour parts' };
      if (rates.cacheWrite5m === null || rates.cacheWrite1h === null)
        return { why: `the catalog has no cache-write price for ${identity.modelId}` };
      numerator +=
        BigInt(cacheWrite5m) * BigInt(rates.cacheWrite5m) + BigInt(cacheWrite1h) * BigInt(rates.cacheWrite1h);
    } else {
      if (rates.cacheWrite === null) return { why: `the catalog has no cache-write price for ${identity.modelId}` };
      numerator += BigInt(call.cacheWrite) * BigInt(rates.cacheWrite);
    }
  }
  return { micros: Number((numerator + MILLION / 2n) / MILLION) };
}
