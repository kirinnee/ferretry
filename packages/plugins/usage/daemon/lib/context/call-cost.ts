import { type AnalyticsPricingRate, normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import { analyticsCatalogAliasGroups, type AnalyticsPricingUnknownReason } from '../analytics/pricing.ts';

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

/** What a request cost, apart by what it was spent on. The parts add up to the request's micros exactly. */
interface PricedParts {
  readonly cached: number;
  /** Input written to the cache (the one a long wait makes the next turn pay again). */
  readonly written: number;
  readonly fresh: number;
  readonly output: number;
}

export type CallPrice = { readonly micros: number; readonly parts: PricedParts } | { readonly why: string };

/**
 * Whether a call is unpriced because the PRICE LIST lacks its model (or a rate of it), as against a transcript that could not be
 * priced for its own reasons (a cache write with no split by lifetime, no timestamp). Only the first is mended by a price edit.
 */
export const isMissingPriceReason = (why: string | undefined): boolean =>
  why !== undefined &&
  (why.startsWith('no price for ') ||
    why.startsWith('the catalog has no ') ||
    why.startsWith('the lists state different prices for '));

/** The model such a sentence names; `undefined` when the reason is not a price missing from the list. */
export const unpricedModelOf = (why: string | undefined): string | undefined =>
  /^(?:no price for (.+) in the rate catalog at that time|the catalog has no \S+ price for (.+)|the lists state different prices for (.+) and its maker states none)$/
    .exec(why ?? '')
    ?.slice(1)
    .find(model => model !== undefined);

/**
 * The reason to name when calls are unpriced for several: the first that a price edit can mend (a model or a rate missing from the
 * list), else the first one. The ORDER of a transcript's calls must not decide whether a kept price is kept.
 */
export const mostMendableWhy = (reasons: readonly (string | undefined)[]): string | undefined =>
  reasons.find(isMissingPriceReason) ?? reasons.find(reason => reason !== undefined);

const MILLION = 1_000_000n;

/**
 * The parts of a price in whole micros: each is rounded alone and the rounding rest goes to the LARGEST, so they add up to
 * the request's `micros` (itself rounded once from the whole) to the micro.
 */
function splitMicros(micros: number, exact: { readonly [K in keyof PricedParts]: bigint }): PricedParts {
  const rounded: Record<keyof PricedParts, number> = {
    cached: Number((exact.cached + MILLION / 2n) / MILLION),
    written: Number((exact.written + MILLION / 2n) / MILLION),
    fresh: Number((exact.fresh + MILLION / 2n) / MILLION),
    output: Number((exact.output + MILLION / 2n) / MILLION),
  };
  const names = Object.keys(rounded) as (keyof PricedParts)[];
  const largest = names.reduce(
    (best, name) => (rounded[name] > rounded[best] ? name : best),
    'cached' as keyof PricedParts,
  );
  rounded[largest] += micros - names.reduce((sum, name) => sum + rounded[name], 0);
  return rounded;
}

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
 * The reason code (the index's own vocabulary, see `costGapSentence`) of a sentence `priceCall` returned, so a running ferret's row
 * states the TRUE reason its calls have no price instead of one fixed word. The sentences are this file's own; a sentence it does not
 * know is `unknown_pricing_model`, the reason that was always stated here before.
 */
export function callGapCode(why: string | undefined): AnalyticsPricingUnknownReason {
  if (why === undefined) return 'unknown_pricing_model';
  if (why.startsWith('the request has no readable timestamp')) return 'invalid_created_at';
  if (why.startsWith('the transcript names no model')) return 'missing_pricing_model';
  if (why.startsWith('the catalog has no reasoning price')) return 'missing_reasoning_rate';
  if (why.startsWith('the transcript does not split')) return 'missing_anthropic_cache_write_split';
  if (why.startsWith('the catalog has no cache-write price')) return 'missing_cache_write_rate';
  if (why.startsWith('the lists state different prices')) return 'conflicting_list_prices';
  return 'unknown_pricing_model';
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
  if (rate.source.kind === 'model_catalog' && rate.source.conflict === true)
    return { why: `the lists state different prices for ${identity.modelId} and its maker states none` };
  const { rates } = ratesForSize(rate, call.input + call.cacheRead + call.cacheWrite);
  const fresh = BigInt(call.input) * BigInt(rates.input);
  const cached = BigInt(call.cacheRead) * BigInt(rates.cachedInput);
  let output = BigInt(call.output - (call.reasoning ?? 0)) * BigInt(rates.output);
  let written = 0n;
  if ((call.reasoning ?? 0) > 0) {
    if (rates.reasoning === null) return { why: `the catalog has no reasoning price for ${identity.modelId}` };
    output += BigInt(call.reasoning ?? 0) * BigInt(rates.reasoning);
  }
  if (call.cacheWrite > 0) {
    if (rate.provider === 'anthropic') {
      const { cacheWrite5m, cacheWrite1h } = call;
      if (cacheWrite5m === undefined || cacheWrite1h === undefined || cacheWrite5m + cacheWrite1h !== call.cacheWrite)
        return { why: 'the transcript does not split this call’s cache write into 5-minute and 1-hour parts' };
      if (rates.cacheWrite5m === null || rates.cacheWrite1h === null)
        return { why: `the catalog has no cache-write price for ${identity.modelId}` };
      written += BigInt(cacheWrite5m) * BigInt(rates.cacheWrite5m) + BigInt(cacheWrite1h) * BigInt(rates.cacheWrite1h);
    } else {
      if (rates.cacheWrite === null) return { why: `the catalog has no cache-write price for ${identity.modelId}` };
      written += BigInt(call.cacheWrite) * BigInt(rates.cacheWrite);
    }
  }
  const micros = Number((fresh + cached + output + written + MILLION / 2n) / MILLION);
  return { micros, parts: splitMicros(micros, { cached, written, fresh, output }) };
}
