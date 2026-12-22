import type { AnalyticsPricingRate } from '../../../contract/index.ts';
import { type Pricer, pricerOf, type TokenCounts, type UnpricedReason } from '../pricing/pricer.ts';

/** Whole USD micros, or the sentence saying why the call has no price (never a free call). */
export type CallPrice = { readonly micros: number } | { readonly why: string };
export type CallPricer = (call: TokenCounts) => CallPrice;

const SPLIT = 'the transcript does not split this call’s cache write into 5-minute and 1-hour parts';

/** The Context sentence of a refusal by the shared pricer. */
function sentence(reason: UnpricedReason, model: string): string {
  switch (reason) {
    case 'invalid_created_at':
      return 'the request has no readable timestamp for price selection';
    case 'missing_pricing_model':
      return 'the transcript names no model for this call';
    case 'unknown_pricing_model':
    case 'pricing_outside_validity_window':
      return `no price for ${model} in the rate catalog at that time`;
    case 'missing_reasoning_rate':
      return `the catalog has no reasoning price for ${model}`;
    case 'missing_anthropic_cache_write_split':
    case 'inconsistent_anthropic_cache_write_split':
      return SPLIT;
    case 'invalid_rate_table':
      return `the catalog has no cache-write price for ${model}`;
    default:
      return 'the request’s token counts cannot be priced';
  }
}

/** A pricer for one answer: the one shared arithmetic, a request's long-context tier applying by its size. */
export function callPricer(catalog: readonly AnalyticsPricingRate[]): CallPricer {
  const pricer: Pricer = pricerOf(catalog);
  return call => {
    // A time that cannot be read is named before a missing model.
    const price = Number.isFinite(call.at) ? pricer.price(call, { perRequest: true }) : undefined;
    if (price === undefined) return { why: sentence('invalid_created_at', '') };
    return price.kind === 'priced'
      ? { micros: price.micros }
      : { why: sentence(price.reason, price.identity?.modelId ?? '') };
  };
}
