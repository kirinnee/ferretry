import {
  type AnalyticsModelIdentity,
  type AnalyticsPricingRate,
  type AnalyticsPricingRates,
  normalizeAnalyticsModelIdentity,
} from '../../../contract/index.ts';

/** What one request or one whole session used. `input` is uncached; cache reads and writes are counted beside it. */
export interface TokenCounts {
  readonly model: string | null | undefined;
  /** The epoch milliseconds the rate is chosen at. */
  readonly at: number;
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Anthropic charges a cache write by how long it is kept; absent when the harness did not split it. */
  readonly cacheWrite5m?: number | null | undefined;
  readonly cacheWrite1h?: number | null | undefined;
  /** Includes `reasoning`. */
  readonly output: number;
  /** The part of `output` named as reasoning; absent is "not said", never zero. */
  readonly reasoning?: number | null | undefined;
}

/** These words are stored in the index and shown as cost gaps: never rename one. */
export type UnpricedReason =
  | 'missing_pricing_model'
  | 'invalid_created_at'
  | 'unknown_pricing_model'
  | 'pricing_outside_validity_window'
  | 'invalid_token_counts'
  | 'negative_non_reasoning_output'
  | 'missing_anthropic_cache_write_split'
  | 'inconsistent_anthropic_cache_write_split'
  | 'missing_reasoning_rate'
  | 'invalid_rate_table'
  | 'cost_out_of_range';

export type Price =
  | {
      readonly kind: 'priced';
      readonly identity: AnalyticsModelIdentity;
      readonly rate: AnalyticsPricingRate;
      readonly micros: number;
    }
  | {
      readonly kind: 'unpriced';
      readonly identity: AnalyticsModelIdentity | null;
      readonly reason: UnpricedReason;
    };

/** One rate catalog, ready to price with. */
export interface Pricer {
  /** The model a spelling names, with the catalog's aliases applied. */
  identify(model: string | null | undefined): AnalyticsModelIdentity | null;
  /** `perRequest`: the counts are one request's, so a long-context tier applies to it by size. */
  price(tokens: TokenCounts, options?: { readonly perRequest?: boolean }): Price;
}

const MILLION = 1_000_000n;
const isCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const baseOf = (spelling: string): string => normalizeAnalyticsModelIdentity(spelling)?.modelId ?? spelling;

/** Exact integer arithmetic: a sum of floating dollars does not add up. */
function costOf(
  tokens: TokenCounts,
  rate: AnalyticsPricingRate,
  rates: AnalyticsPricingRates,
): number | UnpricedReason {
  const { input, cacheRead, cacheWrite, output } = tokens;
  const reasoning = tokens.reasoning ?? 0;
  if (![input, cacheRead, cacheWrite, output, reasoning].every(isCount)) return 'invalid_token_counts';
  if (reasoning > output) return 'negative_non_reasoning_output';
  let total =
    BigInt(input) * BigInt(rates.input) +
    BigInt(cacheRead) * BigInt(rates.cachedInput) +
    BigInt(output - reasoning) * BigInt(rates.output);
  if (reasoning > 0) {
    if (rates.reasoning === null) return 'missing_reasoning_rate';
    total += BigInt(reasoning) * BigInt(rates.reasoning);
  }
  if (cacheWrite > 0 && rate.provider === 'anthropic') {
    const { cacheWrite5m: short, cacheWrite1h: long } = tokens;
    if (short === null || short === undefined || long === null || long === undefined)
      return 'missing_anthropic_cache_write_split';
    if (!isCount(short) || !isCount(long)) return 'invalid_token_counts';
    if (short + long !== cacheWrite) return 'inconsistent_anthropic_cache_write_split';
    if (rates.cacheWrite5m === null || rates.cacheWrite1h === null) return 'invalid_rate_table';
    total += BigInt(short) * BigInt(rates.cacheWrite5m) + BigInt(long) * BigInt(rates.cacheWrite1h);
  } else if (cacheWrite > 0) {
    if (rates.cacheWrite === null) return 'invalid_rate_table';
    total += BigInt(cacheWrite) * BigInt(rates.cacheWrite);
  }
  const micros = (total + MILLION / 2n) / MILLION;
  return micros > BigInt(Number.MAX_SAFE_INTEGER) ? 'cost_out_of_range' : Number(micros);
}

/** Reads the catalog once, so pricing many rows does not walk it for each. */
export function pricerOf(catalog: readonly AnalyticsPricingRate[]): Pricer {
  const namedBy = new Map<string, Set<string>>();
  const windows = new Map<string, AnalyticsPricingRate[]>();
  for (const rate of catalog) {
    const model = baseOf(rate.modelId);
    windows.set(model, [...(windows.get(model) ?? []), rate]);
    for (const spelling of [rate.modelId, ...rate.aliases].map(baseOf))
      namedBy.set(spelling, (namedBy.get(spelling) ?? new Set()).add(model));
  }
  for (const rates of windows.values())
    rates.sort((left, right) => Date.parse(right.validFrom) - Date.parse(left.validFrom));

  const identify: Pricer['identify'] = spelling => {
    const identity = normalizeAnalyticsModelIdentity(spelling);
    const [model, ...others] = namedBy.get(identity?.modelId ?? '') ?? [];
    // A spelling two models claim names neither.
    return identity === null || model === undefined || others.length > 0 ? identity : { ...identity, modelId: model };
  };

  return {
    identify,
    price: (tokens, options) => {
      const identity = identify(tokens.model);
      const unpriced = (reason: UnpricedReason): Price => ({ kind: 'unpriced', identity, reason });
      if (identity === null) return unpriced('missing_pricing_model');
      if (!Number.isFinite(tokens.at)) return unpriced('invalid_created_at');
      const known = windows.get(identity.modelId);
      if (known === undefined) return unpriced('unknown_pricing_model');
      const rate = known.find(
        entry =>
          Date.parse(entry.validFrom) <= tokens.at &&
          (entry.validThrough === null || tokens.at <= Date.parse(entry.validThrough)),
      );
      if (rate === undefined) return unpriced('pricing_outside_validity_window');
      const tier = rate.source.kind === 'model_catalog' ? rate.source.longContext : undefined;
      const long =
        options?.perRequest === true &&
        tier !== undefined &&
        tokens.input + tokens.cacheRead + tokens.cacheWrite > tier.aboveInputTokens;
      const cost = costOf(tokens, rate, long ? tier.rates : rate.rates);
      return typeof cost === 'string' ? unpriced(cost) : { kind: 'priced', identity, rate, micros: cost };
    },
  };
}
