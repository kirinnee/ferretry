/** A person's own price keeps the spellings they claimed, and two different prices with no maker's row give no price at all. */
import { describe, expect, test } from 'bun:test';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { costGapSentence, isPriceAllThatIsMissing, normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import { analyticsCatalogAliasGroups, snapshotAnalyticsUsagePricing } from '../../../daemon/lib/analytics/pricing.ts';
import { callGapCode, priceCall } from '../../../daemon/lib/context/call-cost.ts';
import {
  effectiveAnalyticsPricing,
  modelCatalogPricingRates,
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
  const conflicted = (catalogs: readonly ModelPriceCatalog[]) =>
    modelCatalogPricingRates(catalogs).filter(
      rate => rate.source.kind === 'model_catalog' && rate.source.conflict === true,
    );
  const at = {
    pricingModel: 'm-1',
    createdAt: '2026-12-01T00:00:00.000Z',
    inputTokens: 1000,
    cachedInputTokens: 0,
    outputTokens: 10,
    cacheWriteInputTokens: 0,
    cacheWrite5mInputTokens: null,
    cacheWrite1hInputTokens: null,
    reasoningTokens: null,
  } as never;

  test('with no row of the maker: the rate is kept but flagged, so no reader prices with it, and the reason is the sentence', () => {
    const rates = modelCatalogPricingRates(shops(1, 2));
    expect(conflicted(shops(1, 2))).toHaveLength(1);
    const snapshot = snapshotAnalyticsUsagePricing(at, rates);
    expect(snapshot).toMatchObject({ kind: 'unpriced', reason: 'conflicting_list_prices' });
    const priced = priceCall(
      { model: 'm-1', at: Date.parse('2026-12-01'), input: 1000, cacheRead: 0, cacheWrite: 0, output: 10 } as never,
      rates,
    );
    expect(callGapCode('why' in priced ? priced.why : undefined)).toBe('conflicting_list_prices');
    expect(costGapSentence('conflicting_list_prices', { model: 'm-1' })).toBe(
      'No list price for m-1: two lists state different prices and its maker states none to settle it',
    );
  });

  test('a price the owner types settles it: it stands before every list, so a price is all that such a ferret lacks', () => {
    const own = [
      { ...modelCatalogPricingRates(shops(1, 2))[0], pricingKey: 'operator:m-1', source: { kind: 'manual' } },
    ] as unknown as Parameters<typeof effectiveAnalyticsPricing>[0];
    const rates = effectiveAnalyticsPricing(own, modelCatalogPricingRates(shops(1, 2)));
    expect(snapshotAnalyticsUsagePricing(at, rates).kind).toBe('priced');
    expect(isPriceAllThatIsMissing('conflicting_list_prices')).toBe(true);
  });

  test('a reason that is none of the known ones is the unknown model', () => {
    expect(callGapCode('something else entirely')).toBe('unknown_pricing_model');
  });

  test('the same price twice is one price', () => {
    expect(modelCatalogPricingRates(shops(1, 1))).toHaveLength(1);
    expect(conflicted(shops(1, 1))).toEqual([]);
  });

  test("the maker's row settles it", () => {
    const withMaker = [
      { id: 'openai', codex: { models: [{ id: 'm-1', price: price(3, 'openai') }] } },
      ...shops(1, 2),
    ] as unknown as readonly ModelPriceCatalog[];
    expect(modelCatalogPricingRates(withMaker)).toHaveLength(1);
    expect(conflicted(withMaker)).toEqual([]);
  });

  test('two halves of one list that disagree are a conflict too', () => {
    const halves = [
      {
        id: 'shop-a',
        codex: { models: [{ id: 'm-1', price: price(1, 'openai') }] },
        copilot: { models: [{ id: 'm-1', price: price(2, 'openai') }] },
      },
    ] as unknown as readonly ModelPriceCatalog[];
    expect(conflicted(halves)).toHaveLength(1);
  });
});
