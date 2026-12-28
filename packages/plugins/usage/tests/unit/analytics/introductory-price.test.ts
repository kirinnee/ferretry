/** A price that holds only until a day: both prices stand with their days, and a session is priced at the one in force when it ran. */
import { describe, expect, test } from 'bun:test';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { modelCatalogPricingRates } from '../../../daemon/lib/analytics/model-catalog-rates.ts';
import { priceCall } from '../../../daemon/lib/context/call-cost.ts';

const catalogs = [
  {
    id: 'google-gemini',
    gemini: {
      models: [
        {
          id: 'gemini-x-flash',
          price: {
            provider: 'google',
            input: 1.5,
            output: 7.5,
            cacheRead: 0.15,
            introductory: { until: '2026-12-31', input: 0.75, output: 3.75, cacheRead: 0.075 },
            source: 'https://prices.example.test/gemini',
            verified: '2026-12-26',
          },
        },
      ],
    },
  },
] as unknown as readonly ModelPriceCatalog[];

const rates = modelCatalogPricingRates(catalogs);
const call = (at: string) =>
  ({
    model: 'gemini-x-flash',
    at: Date.parse(at),
    input: 1_000_000,
    cacheRead: 0,
    cacheWrite: 0,
    output: 1_000_000,
  }) as never;

describe('an introductory price', () => {
  test('is two rates with their days, not one', () => {
    expect(rates).toHaveLength(2);
    const [list, intro] = [rates.find(r => r.validThrough === null), rates.find(r => r.validThrough !== null)];
    expect(list?.validFrom).toBe('2027-01-01T00:00:00.000Z');
    expect(intro?.validThrough).toBe('2026-12-31T23:59:59.999Z');
    expect(new Set(rates.map(r => r.pricingKey)).size).toBe(2);
  });

  test('prices a session at the rate in force on the day it ran, the last day included', () => {
    const micros = (at: string): number => {
      const priced = priceCall(call(at), rates);
      if (!('micros' in priced)) throw new Error('unpriced');
      return priced.micros;
    };
    expect(micros('2026-12-31T23:59:59.000Z')).toBe(4_500_000);
    expect(micros('2027-01-01T00:00:00.000Z')).toBe(9_000_000);
    expect(micros('2026-11-01T00:00:00.000Z')).toBe(4_500_000);
  });
});
