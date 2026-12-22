import { describe, expect, test } from 'bun:test';
import { type PricedCall, priceCall } from '../../../daemon/lib/context/call-cost.ts';
import { at, CATALOG, T0 } from '../../support/context-fixtures.ts';

const base: PricedCall = {
  model: 'sonnet-x',
  at: Date.parse(at(0)),
  input: 1_000_000,
  cacheRead: 1_000_000,
  cacheWrite: 0,
  cacheWrite5m: undefined,
  cacheWrite1h: undefined,
  output: 100_000,
  reasoning: undefined,
};

describe('what one request cost', () => {
  test('multiplies each part by its own price: uncached, cached, written and output', () => {
    // 1M×3 + 1M×0.3 + 0.1M×15 = 3 + 0.3 + 1.5 = 4.8 USD; writes 0.2M×3.75 + 0.1M×6 = 0.75 + 0.6
    expect(priceCall(base, CATALOG)).toEqual({ micros: 4_800_000 });
    expect(priceCall({ ...base, cacheWrite: 300_000, cacheWrite5m: 200_000, cacheWrite1h: 100_000 }, CATALOG)).toEqual({
      micros: 4_800_000 + 750_000 + 600_000,
    });
  });

  test('reads the model through its aliases and picks the price in force at that time', () => {
    expect(priceCall({ ...base, model: 'old-x', at: Date.parse('2025-06-01T00:00:00Z') }, CATALOG)).toEqual({
      micros: 4_800_000,
    });
    expect(priceCall({ ...base, model: 'old-x', at: T0 }, CATALOG)).toEqual({
      why: 'no price for old-x in the rate catalog at that time',
    });
  });

  test('says why a call has no price instead of pricing it at zero', () => {
    expect(priceCall({ ...base, model: undefined }, CATALOG)).toEqual({
      why: 'the transcript names no model for this call',
    });
    expect(priceCall({ ...base, model: 'mystery-model' }, CATALOG)).toEqual({
      why: 'no price for mystery-model in the rate catalog at that time',
    });
  });

  test('refuses a Claude cache write whose 5-minute and 1-hour parts are not stated or do not add up', () => {
    const why = 'the transcript does not split this call’s cache write into 5-minute and 1-hour parts';
    expect(priceCall({ ...base, cacheWrite: 300 }, CATALOG)).toEqual({ why });
    expect(priceCall({ ...base, cacheWrite: 300, cacheWrite5m: 100, cacheWrite1h: 100 }, CATALOG)).toEqual({ why });
  });

  test('refuses a write when the catalog states no price for it', () => {
    const noWrite = CATALOG.map(rate =>
      rate.modelId === 'sonnet-x' ? { ...rate, rates: { ...rate.rates, cacheWrite5m: null } } : rate,
    );
    expect(priceCall({ ...base, cacheWrite: 300, cacheWrite5m: 200, cacheWrite1h: 100 }, noWrite)).toEqual({
      why: 'the catalog has no cache-write price for sonnet-x',
    });
    const openai = { ...base, model: 'gpt-noreason', cacheWrite: 300 };
    expect(priceCall(openai, CATALOG)).toEqual({ why: 'the catalog has no cache-write price for gpt-noreason' });
  });

  test('prices another vendor’s cache write at its single write price', () => {
    expect(priceCall({ ...base, model: 'gpt-x', cacheWrite: 1_000_000 }, CATALOG)).toEqual({
      micros: 1_000_000 + 100_000 + 800_000 + 1_250_000,
    });
  });

  test('splits reasoning out of the output only where the catalog prices it', () => {
    expect(priceCall({ ...base, model: 'gpt-x', output: 100_000, reasoning: 40_000 }, CATALOG)).toEqual({
      micros: 1_000_000 + 100_000 + 60_000 * 8 + 40_000 * 8,
    });
    expect(priceCall({ ...base, model: 'gpt-noreason', reasoning: 10 }, CATALOG)).toEqual({
      why: 'the catalog has no reasoning price for gpt-noreason',
    });
  });
});
