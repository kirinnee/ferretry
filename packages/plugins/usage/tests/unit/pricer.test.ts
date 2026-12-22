import { describe, expect, test } from 'bun:test';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { listPriceRates, unclaimedListPrices } from '../../daemon/lib/pricing/list-prices.ts';
import { pricerOf, type TokenCounts } from '../../daemon/lib/pricing/pricer.ts';
import { rate } from '../support/usage-host.ts';

const AT = Date.parse('2026-12-16T09:00:00.000Z');
const counts = (more: Partial<TokenCounts> = {}): TokenCounts => ({
  model: 'claude-opus-5',
  at: AT,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  ...more,
});
const anthropic = rate({
  provider: 'anthropic',
  rates: { ...rate().rates, cacheWrite: null, cacheWrite5m: 18_750_000, cacheWrite1h: 30_000_000 },
});
const micros = (more: Partial<TokenCounts>, with_ = rate()) => {
  const price = pricerOf([with_]).price(counts(more));
  return price.kind === 'priced' ? price.micros : price.reason;
};

describe('what a token count costs', () => {
  test('every count at its own rate, and the sum rounded once', () => {
    expect(micros({ input: 1, cacheRead: 1, cacheWrite: 1, output: 1 })).toBe(112);
    // 0.5 rounds up; a cache read larger than the input takes nothing off it.
    const small = rate({ rates: { ...rate().rates, input: 499_999, cachedInput: 1 } });
    expect(micros({ input: 1 }, small)).toBe(0);
    expect(micros({ input: 1, cacheRead: 1 }, small)).toBe(1);
    expect(micros({ input: 1_000, cacheRead: 5_000 })).toBe(22_500);
  });

  test('reasoning is part of the output: charged at its own rate, or not at all', () => {
    const priced = rate({ rates: { ...rate().rates, reasoning: 100_000_000 } });
    expect(micros({ output: 100, reasoning: 40 }, priced)).toBe(8_500);
    expect(micros({ output: 100, reasoning: 40 })).toBe('missing_reasoning_rate');
    expect(micros({ output: 10, reasoning: 11 }, priced)).toBe('negative_non_reasoning_output');
  });

  test('an Anthropic cache write needs its exact split by how long it is kept', () => {
    expect(micros({ cacheWrite: 100, cacheWrite5m: 60, cacheWrite1h: 40 }, anthropic)).toBe(2_325);
    expect(micros({ cacheWrite: 100 }, anthropic)).toBe('missing_anthropic_cache_write_split');
    expect(micros({ cacheWrite: 100, cacheWrite5m: 60, cacheWrite1h: 41 }, anthropic)).toBe(
      'inconsistent_anthropic_cache_write_split',
    );
    expect(micros({ cacheWrite: 1, cacheWrite5m: 1, cacheWrite1h: -0.5 }, anthropic)).toBe('invalid_token_counts');
    const bare = { ...anthropic, rates: { ...anthropic.rates, cacheWrite1h: null } };
    expect(micros({ cacheWrite: 1, cacheWrite5m: 1, cacheWrite1h: 0 }, bare)).toBe('invalid_rate_table');
    expect(micros({ cacheWrite: 1 }, rate({ rates: { ...rate().rates, cacheWrite: null } }))).toBe(
      'invalid_rate_table',
    );
  });

  test('a count or a cost that is no safe whole number has no price', () => {
    for (const bad of [-1, 0.5, Number.NaN, 2 ** 53]) expect(micros({ input: bad })).toBe('invalid_token_counts');
    expect(micros({ input: Number.MAX_SAFE_INTEGER })).toBe('cost_out_of_range');
  });
});

describe('which rate applies', () => {
  test('the newest one valid at the instant, both ends included', () => {
    const prices = pricerOf([
      rate({ pricingKey: 'old', validThrough: '2026-12-31T00:00:00.000Z' }),
      rate({ pricingKey: 'new', validFrom: '2026-12-16T09:00:00.000Z', validThrough: '2026-12-16T10:00:00.000Z' }),
    ]);
    const keyAt = (at: number) => {
      const price = prices.price(counts({ at }));
      return price.kind === 'priced' ? price.rate.pricingKey : price.reason;
    };
    expect([AT - 1, AT, AT + 3_600_000, AT + 3_600_001].map(keyAt)).toEqual(['old', 'new', 'new', 'old']);
    expect(keyAt(Date.parse('2027-01-01T00:00:00.000Z'))).toBe('pricing_outside_validity_window');
    expect(keyAt(Number.NaN)).toBe('invalid_created_at');
  });

  test('a model by any spelling its catalog knows, and by none that two models claim', () => {
    const prices = pricerOf([
      rate({ aliases: ['opus', 'big'] }),
      rate({ pricingKey: 'b', modelId: 'gpt-6', aliases: ['big'] }),
    ]);
    for (const model of ['claude-opus-5', 'Claude-Opus-5[1m]', 'claude-opus-5-20260101', 'opus'])
      expect(prices.identify(model)?.modelId).toBe('claude-opus-5');
    expect(prices.price(counts({ model: 'big' }))).toMatchObject({ reason: 'unknown_pricing_model' });
    expect(prices.price(counts({ model: null }))).toMatchObject({ reason: 'missing_pricing_model', identity: null });
  });
});

describe('the list prices the model catalogs state', () => {
  const price = {
    provider: 'anthropic' as const,
    input: 5,
    output: 25,
    cacheRead: 0.5,
    cacheWrite5m: 6.25,
    cacheWrite1h: 10,
    source: 'https://prices.example.test',
    verified: '2026-11-01',
  };
  const catalogs = [
    { id: 'gateway', claude: { models: [{ id: 'claude-x', price: { ...price, input: 9 } }] } },
    {
      id: 'anthropic',
      claude: {
        models: [
          { id: 'claude-x', price },
          { id: 'opus', price },
        ],
        tiers: { opus: 'claude-x' },
      },
    },
    {
      id: 'openai',
      codex: {
        models: [
          {
            id: `gpt-${'long'.repeat(28)}`,
            price: {
              ...price,
              provider: 'openai' as const,
              cacheWrite5m: undefined,
              cacheWrite1h: undefined,
              cacheWrite: 7,
              reasoning: 30,
              longContext: { above: 200_000, input: 10, output: 40, cacheRead: 1 },
            },
          },
        ],
      },
    },
  ] as unknown as readonly ModelPriceCatalog[];

  test('one rate per model, from its own maker, in any order of the catalogs', () => {
    const rates = listPriceRates(catalogs);
    expect(listPriceRates(catalogs.toReversed())).toEqual(rates);
    expect(rates).toHaveLength(2);
    expect(rates[0]).toMatchObject({
      pricingKey: 'model-catalog:anthropic:claude-x',
      aliases: ['opus'],
      rates: {
        input: 5_000_000,
        cacheWrite: null,
        cacheWrite5m: 6_250_000,
        cacheWrite1h: 10_000_000,
        reasoning: 25_000_000,
      },
      validFrom: '1970-01-01T00:00:00.000Z',
    });
    expect(rates[1]?.pricingKey.length).toBeLessThanOrEqual(128);
    expect(rates[1]?.rates).toMatchObject({ cacheWrite: 7_000_000, cacheWrite5m: null, reasoning: 30_000_000 });
  });

  test('a model whose maker states no price takes the first catalog’s, by id', () => {
    const gateways = ['b', 'a'].map(id => ({
      id,
      claude: { models: [{ id: 'claude-x', price: { ...price, input: id === 'a' ? 1 : 2 } }] },
    })) as unknown as readonly ModelPriceCatalog[];
    expect(listPriceRates(gateways).map(each => each.rates.input)).toEqual([1_000_000]);
  });

  test('a long request pays the long-context price for all of it, and a whole session never does', () => {
    const [, long] = listPriceRates(catalogs);
    const prices = pricerOf(long === undefined ? [] : [long]);
    const at = (input: number, perRequest: boolean) => {
      const priced = prices.price(counts({ model: long?.modelId, input }), { perRequest });
      return priced.kind === 'priced' ? priced.micros : priced.reason;
    };
    expect([at(200_000, true), at(200_001, true), at(200_001, false)]).toEqual([1_000_000, 2_000_010, 1_000_005]);
  });

  test('the owner’s rate answers for its whole model, by id or alias', () => {
    const owner = [rate({ modelId: 'mine', aliases: ['claude-x-20260101'] })];
    expect(unclaimedListPrices(owner, listPriceRates(catalogs)).map(each => each.provider)).toEqual(['openai']);
  });
});
