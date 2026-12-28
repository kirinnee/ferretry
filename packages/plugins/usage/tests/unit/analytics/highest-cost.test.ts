/** The most a session can have cost: what a day limit counts while the cost itself is only "at least". Made-up models and prices. */
import { describe, expect, test } from 'bun:test';
import type { AnalyticsPricingRate, AnalyticsRawSession } from '../../../contract/index.ts';
import { highestCostOf } from '../../../daemon/lib/analytics/highest-cost.ts';
import { storedSession } from '../../support/analytics-fixtures.ts';

const NOW = '2026-08-01T12:00:00.000Z';
const row = (over: Partial<AnalyticsRawSession> = {}): AnalyticsRawSession => ({
  ...storedSession().raw,
  pricingModel: 'invented-1',
  createdAt: '2026-08-01T08:00:00.000Z',
  equivalentApiCostUsdMicros: 5,
  inputTokens: 1_000_000,
  cachedInputTokens: 1_000_000,
  cacheWriteInputTokens: 1_000_000,
  outputTokens: 1_000_000,
  ...over,
});
const RATES = {
  ...{ input: 3, output: 15, cachedInput: 1, cacheWrite: null, cacheWrite5m: 4, cacheWrite1h: 6 },
  ...{ reasoning: null, image: null, tool: null },
};
const rate = (over: Partial<AnalyticsPricingRate> = {}): AnalyticsPricingRate => ({
  ...{ pricingKey: 'k', modelId: 'invented-1', aliases: [], provider: 'anthropic', currency: 'USD' },
  ...{ rates: RATES, source: { kind: 'manual' }, validFrom: '2026-01-01T00:00:00.000Z', validThrough: null },
  ...{ lastSyncedAt: null, verifiedAt: '2026-01-01T00:00:00.000Z' },
  ...over,
});
const from = (source: object): Partial<AnalyticsPricingRate> => ({
  source: { kind: 'model_catalog', catalog: 'a', sourceUrl: 'https://prices.example.test/a', ...source } as never,
});

describe('the most a session can have cost', () => {
  test('a cache write with no split by lifetime counts at the dearest lifetime', () => {
    expect(highestCostOf(row(), [rate()], NOW)).toBe(3 + 1 + 6 + 15);
  });

  test('a price that changed while it ran counts at the dearer one, a price of another time at none', () => {
    const dearer = rate({ rates: { ...RATES, output: 40 }, validFrom: '2026-08-01T10:00:00.000Z' });
    const later = rate({ rates: { ...RATES, output: 900 }, validFrom: '2026-08-02T00:00:00.000Z' });
    const over = rate({ rates: { ...RATES, output: 900 }, validThrough: '2026-07-31T00:00:00.000Z' });
    expect(highestCostOf(row(), [rate(), dearer, later, over], NOW)).toBe(3 + 1 + 6 + 40);
  });

  test('prompts that add up to a long one count at its rates, shorter ones do not', () => {
    const tiered = (above: number) =>
      rate(from({ longContext: { aboveInputTokens: above, rates: { ...RATES, input: 6, output: 22 } } }));
    expect(highestCostOf(row(), [tiered(2_999_999)], NOW)).toBe(6 + 1 + 6 + 22);
    expect(highestCostOf(row(), [tiered(3_000_000)], NOW)).toBe(3 + 1 + 6 + 15);
  });

  test('it is rounded up and never under the cost the row states', () => {
    const small = { inputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0 };
    expect(highestCostOf(row({ ...small, equivalentApiCostUsdMicros: null }), [rate()], NOW)).toBe(1);
    expect(highestCostOf(row({ ...small, equivalentApiCostUsdMicros: 77.2 }), [rate()], NOW)).toBe(78);
  });

  test('nobody can say it: several models, no price, no tokens, no start, two lists that disagree, a use with no rate', () => {
    expect(highestCostOf(row({ pricingModel: null }), [rate()], NOW)).toBeNull();
    expect(highestCostOf(row({ pricingModel: 'invented-2' }), [rate()], NOW)).toBeNull();
    expect(highestCostOf(row({ outputTokens: null }), [rate()], NOW)).toBeNull();
    expect(highestCostOf(row({ createdAt: null }), [rate()], NOW)).toBeNull();
    expect(highestCostOf(row(), [rate(from({ conflict: true }))], NOW)).toBeNull();
    const noWrite = rate({ rates: { ...RATES, cacheWrite5m: null, cacheWrite1h: null } });
    expect(highestCostOf(row(), [noWrite], NOW)).toBeNull();
    expect(highestCostOf(row({ cacheWriteInputTokens: 0 }), [noWrite], NOW)).toBe(3 + 1 + 15);
  });
});
