/** A person's own price keeps the spellings they claimed, and two different prices with no maker's row give no price at all. */
import { describe, expect, test } from 'bun:test';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import { analyticsCatalogAliasGroups } from '../../../daemon/lib/analytics/pricing.ts';
import {
  effectiveAnalyticsPricing,
  modelCatalogPricingRates,
  modelPriceConflicts,
} from '../../../daemon/lib/analytics/model-catalog-rates.ts';

const price = (input: number, provider = 'anthropic') =>
  provider === 'anthropic'
    ? ({
        provider,
        input,
        output: 25,
        cacheRead: 0.5,
        cacheWrite5m: 6,
        cacheWrite1h: 10,
        source: 'https://p.example.test/x',
        verified: '2026-12-26',
      } as const)
    : ({
        provider,
        input,
        output: 25,
        cacheRead: 0.5,
        source: 'https://p.example.test/x',
        verified: '2026-12-26',
      } as const);

const own = (modelId: string, aliases: string[]) =>
  ({
    pricingKey: `own-${modelId}`,
    modelId,
    aliases,
    provider: 'anthropic',
    currency: 'USD',
    rates: {
      input: 1_000_000,
      output: 2_000_000,
      cachedInput: 100_000,
      cacheWrite: null,
      cacheWrite5m: 1,
      cacheWrite1h: 1,
      reasoning: 2_000_000,
      image: null,
      tool: null,
    },
    source: { kind: 'manual' },
    validFrom: '2026-01-01T00:00:00.000Z',
    validThrough: null,
    verifiedAt: '2026-12-01T00:00:00.000Z',
    lastSyncedAt: null,
  }) as never;

const list = modelCatalogPricingRates([
  { id: 'anthropic', claude: { models: [{ id: 'claude-opus-5-5', price: price(5) }] } },
] as unknown as readonly ModelPriceCatalog[]);

const identityOf = (spelling: string, rates: ReturnType<typeof effectiveAnalyticsPricing>) =>
  normalizeAnalyticsModelIdentity(spelling, analyticsCatalogAliasGroups(rates))?.modelId;

describe("a person's own price against the list's dotted alias", () => {
  test('own price by ALIAS: their row counts, the dashed name keeps the list price', () => {
    const all = effectiveAnalyticsPricing([own('my-claude', ['claude-opus-5.5'])], list);
    expect(identityOf('claude-opus-5.5', all)).toBe('my-claude');
    expect(identityOf('claude-opus-5-5', all)).toBe('claude-opus-5-5');
  });

  test('own price by ID: their row counts, the dashed name keeps the list price', () => {
    const all = effectiveAnalyticsPricing([own('claude-opus-5.5', [])], list);
    expect(identityOf('claude-opus-5.5', all)).toBe('claude-opus-5.5');
    expect(identityOf('claude-opus-5-5', all)).toBe('claude-opus-5-5');
  });
});

describe('two different prices for one model', () => {
  const shops = (a: number, b: number) =>
    [
      { id: 'shop-a', codex: { models: [{ id: 'm-1', price: price(a, 'openai') }] } },
      { id: 'shop-b', codex: { models: [{ id: 'm-1', price: price(b, 'openai') }] } },
    ] as unknown as readonly ModelPriceCatalog[];

  test('with no row of the maker: no price, and one sentence naming both', () => {
    expect(modelCatalogPricingRates(shops(1, 2))).toEqual([]);
    expect(modelPriceConflicts(shops(1, 2)).get('m-1')).toBe(
      'No list price for m-1: shop-a and shop-b state different prices and the maker states none to settle it.',
    );
  });

  test('the same price twice is one price', () => {
    expect(modelCatalogPricingRates(shops(1, 1))).toHaveLength(1);
    expect(modelPriceConflicts(shops(1, 1)).size).toBe(0);
  });

  test("the maker's row settles it", () => {
    const withMaker = [
      { id: 'openai', codex: { models: [{ id: 'm-1', price: price(3, 'openai') }] } },
      ...shops(1, 2),
    ] as unknown as readonly ModelPriceCatalog[];
    expect(modelCatalogPricingRates(withMaker)).toHaveLength(1);
    expect(modelPriceConflicts(withMaker).size).toBe(0);
  });

  test('two halves of one list that disagree are a conflict too', () => {
    const halves = [
      {
        id: 'shop-a',
        codex: { models: [{ id: 'm-1', price: price(1, 'openai') }] },
        copilot: { models: [{ id: 'm-1', price: price(2, 'openai') }] },
      },
    ] as unknown as readonly ModelPriceCatalog[];
    expect(modelCatalogPricingRates(halves)).toEqual([]);
  });
});
