/**
 * Piece 91: every model of the shipped default lists has a list price (its own, or the one of the same model in its maker's
 * catalog) or says in a sentence why it has none. A bare "unpriced" is how the owner met 37 of 101 entries; this keeps it from
 * coming back when a list gains a model. The lists are Logins' built-ins, read as data.
 */
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { normalizeAnalyticsModelIdentity } from '../../../contract/index.ts';
import { analyticsCatalogAliasGroups } from '../../../daemon/lib/analytics/pricing.ts';
import {
  dottedSpellings,
  modelCatalogPricingRates,
  PRICED_HALVES,
} from '../../../daemon/lib/analytics/model-catalog-rates.ts';

interface BuiltInModel {
  readonly id: string;
  readonly price?: unknown;
  readonly noPrice?: string;
}
type BuiltIns = {
  readonly models: Record<string, Record<string, { readonly models?: readonly BuiltInModel[] } | string | undefined>>;
};

const builtIns = (await Bun.file(
  join(import.meta.dir, '../../../../logins/daemon/lib/built-ins.json'),
).json()) as BuiltIns;
const catalogs = Object.entries(builtIns.models).map(([id, catalog]) => ({
  id,
  ...Object.fromEntries(
    PRICED_HALVES.flatMap(half => {
      const models = (catalog[half] as { models?: readonly BuiltInModel[] } | undefined)?.models;
      return models === undefined
        ? []
        : [[half, { models: models.flatMap(m => (m.price === undefined ? [] : [{ id: m.id, price: m.price }])) }]];
    }),
  ),
})) as unknown as readonly ModelPriceCatalog[];
const rates = modelCatalogPricingRates(catalogs);
const groups = analyticsCatalogAliasGroups(rates);

describe('the shipped default model lists', () => {
  test('every model has a list price, or a plain sentence saying why not', () => {
    const bare: string[] = [];
    let seen = 0;
    for (const [catalogId, catalog] of Object.entries(builtIns.models)) {
      for (const half of PRICED_HALVES) {
        for (const model of (catalog[half] as { models?: readonly BuiltInModel[] } | undefined)?.models ?? []) {
          seen += 1;
          const identity = normalizeAnalyticsModelIdentity(model.id, groups)?.modelId;
          const priced = rates.some(rate => normalizeAnalyticsModelIdentity(rate.modelId)?.modelId === identity);
          const reason = typeof model.noPrice === 'string' && model.noPrice.length > 10;
          if (!priced && !reason) bare.push(`${catalogId}/${half}/${model.id}`);
        }
      }
    }
    expect(seen).toBeGreaterThan(90);
    expect(bare).toEqual([]);
  });

  test('a model with a reason is not also priced somewhere, so the sentence never contradicts a number', () => {
    const contradicted: string[] = [];
    for (const [catalogId, catalog] of Object.entries(builtIns.models)) {
      for (const half of PRICED_HALVES) {
        for (const model of (catalog[half] as { models?: readonly BuiltInModel[] } | undefined)?.models ?? []) {
          if (model.noPrice === undefined) continue;
          const identity = normalizeAnalyticsModelIdentity(model.id, groups)?.modelId;
          if (rates.some(rate => normalizeAnalyticsModelIdentity(rate.modelId)?.modelId === identity))
            contradicted.push(`${catalogId}/${half}/${model.id}`);
        }
      }
    }
    expect(contradicted).toEqual([]);
  });

  test("GitHub Copilot's dotted Claude spelling is priced by the maker's entry, with no second price", () => {
    const opus = rates.find(rate => rate.modelId === 'claude-opus-5-5');
    expect(opus?.aliases).toContain('claude-opus-5.5');
    expect(normalizeAnalyticsModelIdentity('claude-opus-5.5', groups)?.modelId).toBe('claude-opus-5-5');
    expect(rates.filter(rate => rate.modelId === 'claude-opus-5.5')).toEqual([]);
  });

  test('only a Claude id with a trailing version pair gets a dotted spelling', () => {
    expect(dottedSpellings('claude-sonnet-5-6')).toEqual(['claude-sonnet-5.6']);
    expect(dottedSpellings('gpt-6.2-sol')).toEqual([]);
    expect(dottedSpellings('claude-opus-5')).toEqual([]);
  });
});

describe('the shipped lists agree with themselves', () => {
  test('no model has two different prices and no maker row to settle it', () => {
    expect(
      rates
        .filter(rate => rate.source.kind === 'model_catalog' && rate.source.conflict === true)
        .map(rate => rate.modelId),
    ).toEqual([]);
  });
});
