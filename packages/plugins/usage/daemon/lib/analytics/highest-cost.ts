/**
 * THE MOST a session can have cost, from the tokens its row holds: every token at the highest rate its model had while the session could
 * run, the long-prompt rates included when the prompts add up to one, and every cache write at the dearest lifetime. It answers for a row
 * whose own cost is only "at least" (a cache write with no split by lifetime, a very long prompt, a price that changed), so a limit can
 * count such a session without passing a floor off as its cost.
 *
 * `null`: no bound can be stated (several models, no price, two lists that disagree, a kind of token with no rate, no tokens). It bounds
 * the PRICE of the tokens the row holds; a row that may lack tokens is the caller's to refuse (`spent-today.ts`). Pure.
 */
import {
  type AnalyticsPricingRate,
  type AnalyticsPricingRates,
  type AnalyticsRawSession,
  normalizeAnalyticsModelIdentity,
} from '../../../contract/index.ts';
import { analyticsCatalogAliasGroups } from './pricing.ts';

const MILLION = 1_000_000n;

/** The rates a request of this entry may have been charged: its own, and the long-prompt ones when `prompts` could hold such a request. */
const ratesOf = (entry: AnalyticsPricingRate, prompts: number): readonly AnalyticsPricingRates[] => {
  const tier = entry.source.kind === 'model_catalog' ? entry.source.longContext : undefined;
  return tier !== undefined && prompts > tier.aboveInputTokens ? [entry.rates, tier.rates] : [entry.rates];
};

export function highestCostOf(
  raw: AnalyticsRawSession,
  catalog: readonly AnalyticsPricingRate[],
  now: string,
): number | null {
  const { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens } = raw;
  if (inputTokens === null || cachedInputTokens === null || cacheWriteInputTokens === null || outputTokens === null)
    return null;
  const model = normalizeAnalyticsModelIdentity(raw.pricingModel, analyticsCatalogAliasGroups(catalog))?.modelId;
  const from = Date.parse(raw.createdAt ?? '');
  if (model === undefined || Number.isNaN(from)) return null;
  const entries = catalog.filter(
    entry =>
      normalizeAnalyticsModelIdentity(entry.modelId)?.modelId === model &&
      Date.parse(entry.validFrom) <= Date.parse(now) &&
      (entry.validThrough === null || Date.parse(entry.validThrough) >= from),
  );
  if (entries.some(entry => entry.source.kind === 'model_catalog' && entry.source.conflict === true)) return null;
  const rates = entries.flatMap(entry => ratesOf(entry, inputTokens + cachedInputTokens + cacheWriteInputTokens));
  const parts: readonly (readonly [number, readonly (number | null)[]])[] = [
    [inputTokens, rates.map(rate => rate.input)],
    [cachedInputTokens, rates.map(rate => rate.cachedInput)],
    [cacheWriteInputTokens, rates.flatMap(rate => [rate.cacheWrite, rate.cacheWrite5m, rate.cacheWrite1h])],
    [outputTokens, rates.flatMap(rate => [rate.output, rate.reasoning])],
  ];
  let total = 0n;
  for (const [tokens, prices] of parts) {
    if (tokens === 0) continue;
    const known = prices.filter(price => price !== null);
    if (known.length === 0) return null;
    total += BigInt(tokens) * BigInt(Math.max(...known));
  }
  // Rounded UP: it is the most the session can have cost, and never under a cost the row already states.
  return Math.max(Number((total + MILLION - 1n) / MILLION), Math.ceil(raw.equivalentApiCostUsdMicros ?? 0));
}
