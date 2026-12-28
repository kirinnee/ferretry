/**
 * An ENDED session is priced once from its totals, at the price in force the day it began. Two things the totals cannot see make that
 * figure too low, so the row says "at least": a request over the model's long-prompt size, and a price that changed while it ran. The
 * rates below are invented; every figure is worked out by hand in the comment beside it.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { type AnalyticsPricingRate, type AnalyticsRawSession, costFloorSentence } from '../../../contract/index.ts';
import { costFloorOf, withCostEvidence } from '../../../daemon/lib/analytics/cost-evidence.ts';
import { priceCall } from '../../../daemon/lib/context/call-cost.ts';
import { snapshotAnalyticsUsagePricing } from '../../../daemon/lib/analytics/pricing.ts';
import type { AnalyticsStoredSession } from '../../../daemon/lib/analytics/store.ts';

const rates = (input: number, output: number, cachedInput = 0) => ({
  input: input * 1_000_000,
  output: output * 1_000_000,
  cachedInput: cachedInput * 1_000_000,
  cacheWrite: null,
  cacheWrite5m: null,
  cacheWrite1h: null,
  reasoning: null,
  image: null,
  tool: null,
});

const rate = (patch: Partial<AnalyticsPricingRate>): AnalyticsPricingRate => ({
  pricingKey: 'k',
  modelId: 'model-x',
  aliases: [],
  provider: 'xai',
  currency: 'USD',
  rates: rates(3, 15, 0.75),
  source: { kind: 'manual' },
  verifiedAt: '2026-12-26T00:00:00.000Z',
  validFrom: '1970-01-01T00:00:00.000Z',
  validThrough: null,
  lastSyncedAt: null,
  ...patch,
});

/** Grok 4.7: $3 in, $15 out per million; a prompt over 199,999 tokens is priced whole at $6 in, $30 out. */
const GROK: AnalyticsPricingRate = rate({
  pricingKey: 'grok',
  modelId: 'grok-4.7',
  source: {
    kind: 'model_catalog',
    catalog: 'xai',
    sourceUrl: 'https://prices.example.test/xai',
    longContext: { aboveInputTokens: 199_999, rates: rates(6, 30, 1.5) },
  },
});

/** Gemini 3.8 Flash: introductory $0.50 in, $2 out through 2026-12-31; the list price $1 in, $4 out from 2027-01-01. */
const GEMINI_INTRO = rate({
  pricingKey: 'gemini-intro',
  modelId: 'gemini-3.8-flash',
  provider: 'google',
  rates: rates(0.5, 2),
  validThrough: '2026-12-31T23:59:59.999Z',
});
const GEMINI_LIST = rate({
  pricingKey: 'gemini-list',
  modelId: 'gemini-3.8-flash',
  provider: 'google',
  rates: rates(1, 4),
  validFrom: '2027-01-01T00:00:00.000Z',
});

const row = (patch: Partial<AnalyticsRawSession>): AnalyticsRawSession => ({
  id: 's1',
  agent: 'a',
  model: null,
  contextWindow: null,
  harness: 'grok',
  mode: null,
  status: 'completed',
  label: null,
  cwd: null,
  parent: null,
  day: '2026-12-31',
  week: '2026-12-28',
  createdAt: '2026-12-31T20:00:00.000Z',
  pricingModel: null,
  equivalentApiCostUsdMicros: null,
  tokens: null,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  cacheWrite5mInputTokens: 0,
  cacheWrite1hInputTokens: 0,
  reasoningTokens: null,
  turns: 1,
  durationMs: 1,
  activeDurationMs: 1,
  machine: null,
  timeToFirstOutputMs: 1,
  contextEndPercent: 1,
  stalled: false,
  failed: false,
  completed: true,
  ...patch,
});

/** What the daemon stores for an ended session: the totals priced once at the rate in force when it began. */
function ended(
  catalog: readonly AnalyticsPricingRate[],
  model: string,
  tokens: { input: number; output: number },
  createdAt: string,
  finishedAt: string,
): AnalyticsStoredSession {
  const usage = {
    pricingModel: model,
    createdAt,
    inputTokens: tokens.input,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    cacheWrite5mInputTokens: 0,
    cacheWrite1hInputTokens: 0,
    outputTokens: tokens.output,
  };
  const pricing = snapshotAnalyticsUsagePricing(usage, catalog);
  if (pricing.kind !== 'priced') throw new Error('the fixture must price');
  return {
    raw: row({
      pricingModel: model,
      createdAt,
      equivalentApiCostUsdMicros: pricing.equivalentApiCostUsdMicros,
      tokens: tokens.input + tokens.output,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
    }),
    finishedAt,
    usageRefusal: null,
    pricing,
    signature: 'x',
    ingestedAt: finishedAt,
  };
}

const NOW = '2027-01-04T00:00:00.000Z';

describe('an ended session with a long-prompt price', () => {
  // One request of 300,000 new input tokens and 1,000 output tokens.
  const tokens = { input: 300_000, output: 1_000 };

  it('should be priced short from its totals and say at least', () => {
    // Short price by hand: 300,000 x $3 / 1M = $0.90, plus 1,000 x $15 / 1M = $0.015: $0.915 = 915,000 micros.
    const session = ended([GROK], 'grok-4.7', tokens, '2026-12-27T10:00:00.000Z', '2026-12-27T11:00:00.000Z');
    should(session.raw.equivalentApiCostUsdMicros).equal(915_000);

    should(costFloorOf(session, [GROK])).deepEqual({ reason: 'long_prompt', usdMicros: 915_000 });
    const wire = withCostEvidence(session, [GROK], NOW);
    should(wire.costFloor).equal('long_prompt');
    should(wire.equivalentApiCostUsdMicros).equal(915_000);
  });

  it('should be priced at its tier while it RUNS, request by request: twice the short figure here', () => {
    // At the long price by hand: 300,000 x $6 / 1M = $1.80, plus 1,000 x $30 / 1M = $0.03: $1.83 = 1,830,000 micros.
    const live = priceCall(
      {
        model: 'grok-4.7',
        at: Date.parse('2026-12-27T10:30:00.000Z'),
        input: 300_000,
        cacheRead: 0,
        cacheWrite: 0,
        cacheWrite5m: undefined,
        cacheWrite1h: undefined,
        output: 1_000,
        reasoning: undefined,
      },
      [GROK],
    );
    should(live).have.property('micros', 1_830_000);
  });

  it('should say nothing when the prompts of the whole session cannot reach the size', () => {
    // 190,000 new input tokens in all: no single request can be over 199,999.
    const session = ended(
      [GROK],
      'grok-4.7',
      { input: 190_000, output: 1_000 },
      '2026-12-27T10:00:00.000Z',
      '2026-12-27T11:00:00.000Z',
    );
    should(costFloorOf(session, [GROK])).be.null();
    should(withCostEvidence(session, [GROK], NOW).costFloor).be.undefined();
  });

  it('should count a prompt that reaches the size exactly as over it only above the line', () => {
    const at = (input: number) =>
      costFloorOf(
        ended([GROK], 'grok-4.7', { input, output: 1 }, '2026-12-27T10:00:00.000Z', '2026-12-27T11:00:00.000Z'),
        [GROK],
      );
    should(at(199_999)).be.null();
    should(at(200_000)?.reason).equal('long_prompt');
  });

  it('should say nothing about a model with no long-prompt price', () => {
    const plain = rate({ pricingKey: 'plain', modelId: 'plain-x' });
    const session = ended([plain], 'plain-x', tokens, '2026-12-27T10:00:00.000Z', '2026-12-27T11:00:00.000Z');
    should(costFloorOf(session, [plain])).be.null();
  });
});

describe('an ended session across a price change', () => {
  // 1,000,000 input and 100,000 output tokens, begun Dec 31 8 PM UTC and ended Jan 3 8 AM UTC.
  const tokens = { input: 1_000_000, output: 100_000 };
  const began = '2026-12-31T20:00:00.000Z';
  const finished = '2027-01-03T08:00:00.000Z';

  it('should be priced at the day it began and say at least when the price then rose', () => {
    // Introductory price by hand: 1M x $0.50 / 1M = $0.50, plus 100,000 x $2 / 1M = $0.20: $0.70 = 700,000 micros.
    // The list price would make it $1.00 + $0.40 = $1.40, so the real cost is somewhere from $0.70 up.
    const session = ended([GEMINI_INTRO, GEMINI_LIST], 'gemini-3.8-flash', tokens, began, finished);
    should(session.raw.equivalentApiCostUsdMicros).equal(700_000);

    should(costFloorOf(session, [GEMINI_INTRO, GEMINI_LIST])).deepEqual({
      reason: 'price_changed',
      usdMicros: 700_000,
    });
  });

  it('should count the LOWER price when the price fell, so the figure is never above what it could have cost', () => {
    const fell = [
      { ...GEMINI_INTRO, rates: rates(1, 4) },
      { ...GEMINI_LIST, rates: rates(0.5, 2) },
    ];
    // Begun at $1.40 (1M x $1 + 100,000 x $4), the price fell to $0.70 on Jan 1: at least $0.70 stands.
    const session = ended(fell, 'gemini-3.8-flash', tokens, began, finished);
    should(session.raw.equivalentApiCostUsdMicros).equal(1_400_000);

    should(costFloorOf(session, fell)).deepEqual({ reason: 'price_changed', usdMicros: 700_000 });
    const wire = withCostEvidence(session, fell, NOW);
    should(wire.equivalentApiCostUsdMicros).equal(700_000);
    should(wire.costFloor).equal('price_changed');
  });

  it('should say nothing when the session ended before the new price came in force', () => {
    const session = ended([GEMINI_INTRO, GEMINI_LIST], 'gemini-3.8-flash', tokens, began, '2026-12-31T23:00:00.000Z');
    should(costFloorOf(session, [GEMINI_INTRO, GEMINI_LIST])).be.null();
  });

  it('should say nothing when a later entry states the same prices', () => {
    const same = [GEMINI_INTRO, { ...GEMINI_LIST, rates: GEMINI_INTRO.rates }];
    const session = ended(same, 'gemini-3.8-flash', tokens, began, finished);
    should(costFloorOf(session, same)).be.null();
  });
});

describe('no figure to qualify', () => {
  const session = ended(
    [GROK],
    'grok-4.7',
    { input: 300_000, output: 1_000 },
    '2026-12-27T10:00:00.000Z',
    '2026-12-27T11:00:00.000Z',
  );

  it('should say nothing for a session with no cost, with no catalog, or whose times do not read', () => {
    should(costFloorOf({ ...session, raw: { ...session.raw, equivalentApiCostUsdMicros: null } }, [GROK])).be.null();
    should(costFloorOf({ ...session, pricing: null }, [GROK])).be.null();
    should(costFloorOf(session, undefined)).be.null();
    should(costFloorOf({ ...session, finishedAt: 'not a time' }, [GROK])).be.null();
    should(costFloorOf({ ...session, raw: { ...session.raw, createdAt: null } }, [GROK])).be.null();
  });
});

describe('the words', () => {
  it('should name each reason with the model, and show an unknown one as itself', () => {
    should(costFloorSentence('long_prompt', { model: 'grok-4.7' })).equal(
      'A request may have gone over the long-prompt size of grok-4.7, where the whole request costs more: at least this much',
    );
    should(costFloorSentence('price_changed', { model: 'gemini-3.8-flash' })).equal(
      'The price of gemini-3.8-flash changed while this ran, and the lower price is counted: at least this much',
    );
    should(costFloorSentence('something_new')).equal('something new: at least this much');
  });
});
