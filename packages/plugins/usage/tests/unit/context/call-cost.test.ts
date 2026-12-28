import { describe, expect, test } from 'bun:test';
import {
  isMissingPriceReason,
  mostMendableWhy,
  type PricedCall,
  priceCall,
  unpricedModelOf,
} from '../../../daemon/lib/context/call-cost.ts';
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
    expect(priceCall(base, CATALOG)).toMatchObject({ micros: 4_800_000 });
    expect(
      priceCall({ ...base, cacheWrite: 300_000, cacheWrite5m: 200_000, cacheWrite1h: 100_000 }, CATALOG),
    ).toMatchObject({
      micros: 4_800_000 + 750_000 + 600_000,
    });
  });

  test('reads the model through its aliases and picks the price in force at that time', () => {
    expect(priceCall({ ...base, model: 'old-x', at: Date.parse('2025-06-01T00:00:00Z') }, CATALOG)).toMatchObject({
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
    expect(priceCall({ ...base, model: 'gpt-x', cacheWrite: 1_000_000 }, CATALOG)).toMatchObject({
      micros: 1_000_000 + 100_000 + 800_000 + 1_250_000,
    });
  });

  test('splits reasoning out of the output only where the catalog prices it', () => {
    expect(priceCall({ ...base, model: 'gpt-x', output: 100_000, reasoning: 40_000 }, CATALOG)).toMatchObject({
      micros: 1_000_000 + 100_000 + 60_000 * 8 + 40_000 * 8,
    });
    expect(priceCall({ ...base, model: 'gpt-noreason', reasoning: 10 }, CATALOG)).toEqual({
      why: 'the catalog has no reasoning price for gpt-noreason',
    });
  });
});

/** A request above the model's long-context size is priced, whole, at its long-context rates (GPT-6.3 Astra: 8/40 → 16/60). */
describe('a model with a long-context price', () => {
  const rates = (input: number, output: number, cachedInput: number, cacheWrite: number) => ({
    input: input * 1_000_000,
    output: output * 1_000_000,
    cachedInput: cachedInput * 1_000_000,
    cacheWrite: cacheWrite * 1_000_000,
    cacheWrite5m: null,
    cacheWrite1h: null,
    reasoning: output * 1_000_000,
    image: null,
    tool: null,
  });
  const tiered = CATALOG.map(rate =>
    rate.modelId === 'gpt-x'
      ? {
          ...rate,
          rates: rates(8, 40, 0.4, 10),
          source: {
            kind: 'model_catalog' as const,
            catalog: 'openai',
            sourceUrl: 'https://prices.example.test/openai',
            longContext: { aboveInputTokens: 272_000, rates: rates(16, 60, 0.8, 20) },
          },
        }
      : rate,
  );
  const call: PricedCall = {
    ...base,
    model: 'gpt-x',
    input: 100_000,
    cacheRead: 100_000,
    cacheWrite: 72_000,
    output: 10_000,
    reasoning: undefined,
  };
  // 272 000 input tokens in all (new + cache read + cache write): the last size that is still the short price.
  const short = 100_000 * 8 + 100_000 * 0.4 + 72_000 * 10 + 10_000 * 40;
  const long = 100_000 * 16 + 100_000 * 0.8 + 72_000 * 20 + 10_000 * 60;

  test('stays at the short rates up to 272 000 input tokens, cache included', () => {
    expect(priceCall(call, tiered)).toMatchObject({ micros: short });
  });

  test('takes the long rates for the whole request one token above it', () => {
    expect(priceCall({ ...call, input: 100_001 }, tiered)).toMatchObject({
      micros: long + 1 * 16 - 0, // the extra uncached token, at the long input rate
    });
  });

  test('counts a big cache read toward the size, not only the new input', () => {
    const cached = { ...call, input: 10, cacheRead: 300_000, cacheWrite: 0, output: 1_000 };
    expect(priceCall(cached, tiered)).toMatchObject({ micros: 10 * 16 + 300_000 * 0.8 + 1_000 * 60 });
  });

  test('a model with no long-context price keeps one price at every size', () => {
    const huge = { ...call, model: 'gpt-noreason', input: 900_000, cacheRead: 0, cacheWrite: 0, output: 0 };
    expect(priceCall(huge, tiered)).toMatchObject({ micros: 900_000 * 3 });
  });
});

describe('what one request cost, apart by what it was spent on', () => {
  test('the four parts add up to the price to the micro, whatever the rounding', () => {
    for (const request of [
      base,
      { ...base, cacheWrite: 301, cacheWrite5m: 200, cacheWrite1h: 101 },
      { ...base, input: 7, cacheRead: 11, output: 13 },
      { ...base, model: 'gpt-x', input: 3, cacheRead: 5, output: 9, reasoning: 4, cacheWrite: 7 },
    ]) {
      const price = priceCall(request, CATALOG);
      if (!('parts' in price)) throw new Error('priced');
      expect(price.parts.cached + price.parts.written + price.parts.fresh + price.parts.output).toBe(price.micros);
    }
    const price = priceCall({ ...base, cacheWrite: 300_000, cacheWrite5m: 200_000, cacheWrite1h: 100_000 }, CATALOG);
    expect(price).toMatchObject({
      parts: { cached: 300_000, written: 1_350_000, fresh: 3_000_000, output: 1_500_000 },
    });
  });

  test('names the reasons only a price edit can mend: the model or a rate is missing from the list', () => {
    const unknownModel = priceCall({ ...base, model: 'not-on-the-list' }, CATALOG);
    expect(isMissingPriceReason('why' in unknownModel ? unknownModel.why : undefined)).toBe(true);
    expect(isMissingPriceReason('the catalog has no reasoning price for sonnet-x')).toBe(true);
    expect(isMissingPriceReason('the lists state different prices for sonnet-x and its maker states none')).toBe(true);
    // A transcript that cannot be priced for its own reasons, and no reason at all, are not a missing price.
    expect(
      isMissingPriceReason('the transcript does not split this call’s cache write into 5-minute and 1-hour parts'),
    ).toBe(false);
    expect(isMissingPriceReason('the request has no readable timestamp for price selection')).toBe(false);
    expect(isMissingPriceReason(undefined)).toBe(false);
  });

  test('names the model that a missing price is about, from every sentence of its own, and none from the others', () => {
    const unknown = priceCall({ ...base, model: 'mystery-1' }, CATALOG);
    expect(unpricedModelOf('why' in unknown ? unknown.why : undefined)).toBe('mystery-1');
    expect(unpricedModelOf('the catalog has no reasoning price for sonnet-x')).toBe('sonnet-x');
    expect(unpricedModelOf('the catalog has no cache-write price for sonnet-x')).toBe('sonnet-x');
    expect(unpricedModelOf('the lists state different prices for sonnet-x and its maker states none')).toBe('sonnet-x');
    expect(unpricedModelOf('the request has no readable timestamp for price selection')).toBeUndefined();
    expect(unpricedModelOf(undefined)).toBeUndefined();
  });

  test('names the reason a price edit can mend, whatever order the calls came in', () => {
    const split = 'the transcript does not split this call’s cache write into 5-minute and 1-hour parts';
    const missing = 'no price for claude-haiku-5-5 in the rate catalog at that time';
    expect(mostMendableWhy([split, missing])).toBe(missing);
    expect(mostMendableWhy([missing, split])).toBe(missing);
    expect(mostMendableWhy([undefined, split])).toBe(split);
    expect(mostMendableWhy([undefined])).toBeUndefined();
    expect(mostMendableWhy([])).toBeUndefined();
  });
});
