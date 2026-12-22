import { describe, expect, test } from 'bun:test';
import type { ModelPriceCatalog } from '@ferretry/plugin-logins/contract';
import { modelCatalogPricingRates } from '../../../daemon/lib/analytics/model-catalog-rates.ts';
import { emptyFold } from '../../../daemon/lib/context/fold-state.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { rollWindows } from '../../../daemon/lib/context/rolling.ts';
import { settings, T0, usage } from '../../support/context-fixtures.ts';

/**
 * EVERY CODEX AND GLM MODEL THE FLEET RUNS PRICES, end to end: a transcript of that harness's shape, folded against the
 * rates the model catalogs give (the maker's list price, per million tokens), costs what its tokens cost and is never
 * "unknown". The prices below are the shipped catalogs' (`logins/daemon/data/models/{openai,zai}.yaml`); Logins' own test pins
 * that those files state them with a source.
 */
const price = (provider: 'openai' | 'zai', input: number, output: number, cacheRead: number, cacheWrite: number) => ({
  provider,
  input,
  output,
  cacheRead,
  cacheWrite,
  source: 'https://example.com/prices',
  verified: '2026-12-21',
});

const CATALOGS: readonly ModelPriceCatalog[] = [
  {
    id: 'openai',
    codex: {
      models: [
        { id: 'gpt-6.3-astra', price: price('openai', 8, 40, 0.4, 10) },
        { id: 'gpt-6.2-sol', price: price('openai', 2, 10, 0.1, 2.5) },
        { id: 'gpt-6.1-sol', price: price('openai', 2, 10, 0.1, 2.5) },
        { id: 'gpt-6-astra', price: price('openai', 10, 50, 1, 12.5) },
        { id: 'gpt-6-luna', price: price('openai', 0.1, 0.5, 0.01, 0.125) },
      ],
    },
  },
  {
    id: 'zai',
    claude: {
      models: [
        { id: 'glm-5.4', price: price('zai', 1.4, 4.4, 0.26, 1.4) },
        { id: 'glm-5.3', price: price('zai', 1.4, 4.4, 0.26, 1.4) },
        { id: 'glm-5.3-flash', price: price('zai', 0.15, 0.5, 0.03, 0.15) },
      ],
    },
  },
];
const RATES = modelCatalogPricingRates(CATALOGS);

// One call: 1 000 uncached input, 9 000 cached input, 200 output (50 of it reasoning for Codex), 500 cache write for GLM.
const codex: readonly (readonly [string, number, number, number])[] = [
  ['gpt-6.3-astra', 8, 0.4, 40],
  ['gpt-6.2-sol', 2, 0.1, 10],
  ['gpt-6.1-sol', 2, 0.1, 10],
  ['gpt-6-astra', 10, 1, 50],
  ['gpt-6-luna', 0.1, 0.01, 0.5],
];
const glm: readonly (readonly [string, number, number, number, number])[] = [
  ['glm-5.4', 1.4, 0.26, 4.4, 1.4],
  ['glm-5.4[1m]', 1.4, 0.26, 4.4, 1.4],
  ['glm-5.3', 1.4, 0.26, 4.4, 1.4],
  ['glm-5.3-flash', 0.15, 0.03, 0.5, 0.15],
];

describe('a Codex session, whose usage records carry no model (the model comes from its settings)', () => {
  for (const [model, input, cacheRead, output] of codex)
    test(`prices ${model} at the list price, and the call lands in the model's window`, () => {
      // Arrange
      const fold = emptyFold();

      // Act
      foldEvents(
        fold,
        [
          settings(0, { harness: 'codex', model, effort: 'high' }),
          usage(1, {
            harness: 'codex',
            cachePolicy: 'read-only',
            model: undefined,
            messageId: 'm1',
            input: 1_000,
            cacheRead: 9_000,
            cacheWrite: undefined,
            cacheWrite5m: undefined,
            cacheWrite1h: undefined,
            output: 200,
            reasoning: 50,
            sessionTotal: 10_200,
          }),
        ],
        RATES,
      );

      // Assert: micros are dollars-per-million times tokens, rounded once.
      expect(fold.totals).toMatchObject({ calls: 1, unpricedCalls: 0 });
      expect(fold.totals.costMicros).toBe(Math.round(1_000 * input + 9_000 * cacheRead + 200 * output));
      expect(rollWindows(fold.windows, T0 + 60_000)['1h'].get(model)).toMatchObject({ calls: 1, unpricedCalls: 0 });
    });
});

describe('a GLM session, run through Claude Code against Z.ai (a model name may carry a [1m] selector)', () => {
  for (const [model, input, cacheRead, output, cacheWrite] of glm)
    test(`prices ${model} at the list price, a cache write at the plain write rate`, () => {
      // Arrange
      const fold = emptyFold();

      // Act
      foldEvents(
        fold,
        [
          usage(1, {
            model,
            messageId: 'm1',
            input: 1_000,
            cacheRead: 9_000,
            cacheWrite: 500,
            cacheWrite5m: 500,
            cacheWrite1h: 0,
            output: 200,
            reasoning: undefined,
          }),
        ],
        RATES,
      );

      // Assert
      expect(fold.totals).toMatchObject({ calls: 1, unpricedCalls: 0 });
      expect(fold.totals.costMicros).toBe(
        Math.round(1_000 * input + 9_000 * cacheRead + 500 * cacheWrite + 200 * output),
      );
    });
});

test('a model with no list price is counted apart, with the reason, never as a free call', () => {
  // Arrange
  const fold = emptyFold();

  // Act
  foldEvents(fold, [usage(1, { model: 'gpt-9-unlisted', messageId: 'm1' })], RATES);

  // Assert
  expect(fold.totals).toMatchObject({ costMicros: 0, unpricedCalls: 1 });
  expect(fold.totals.costWhy).toContain('no price for gpt-9-unlisted');
});
