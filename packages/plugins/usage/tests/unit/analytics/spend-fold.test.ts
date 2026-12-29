import { describe, expect, it } from 'bun:test';
import type { SessionSpend } from '../../../contract/index.ts';
import { foldFromSpend } from '../../../daemon/lib/analytics/spend-fold.ts';
import { INCOMPLETE_USAGE_NOTE } from '../../../daemon/lib/context/fold-state.ts';

/**
 * The Insights row's usage comes from Context's fold, the reader the budget, Context and the live cost count with. The review's
 * made-up session: two requests of two lines each (the fold counts a request once), under one prompt.
 */

type Measured = Extract<SessionSpend, { readonly turns: number }>;
const read = (over: Partial<Measured> = {}): Measured => ({
  status: 'read',
  turns: 1,
  calls: 2,
  // 2 requests: 100 + 200 uncached input, 1,000 cache reads, 3,000 cache writes (input figure holds all three).
  inputTokens: 300 + 1_000 + 3_000,
  cachedInputTokens: 1_000,
  cacheWriteInputTokens: 3_000,
  outputTokens: 500,
  cost: { usdMicros: 41_250, unpricedCalls: 0 },
  ...over,
});

describe('the Insights row from Context’s fold', () => {
  it('takes the uncached input, the cache split, the prompts and the fold’s own dollars', () => {
    const fold = foldFromSpend({ spend: read(), model: 'claude-opus-5' });
    expect(fold.usage).toEqual({
      kind: 'usage',
      usage: {
        pricingModel: 'claude-opus-5',
        inputTokens: 300,
        outputTokens: 500,
        cachedInputTokens: 1_000,
        cacheWriteInputTokens: 3_000,
        cacheWrite5mInputTokens: null,
        cacheWrite1hInputTokens: null,
        reasoningTokens: null,
        costUsdMicros: 41_250,
      },
    });
    // Turns are prompts (the fold's `turns`), never the two requests.
    expect(fold.activity).toEqual({ activeDurationMs: null, turns: 1 });
  });

  it('keeps the dollars that ARE known when a request had no price, as a floor ("at least"), never hiding known money', () => {
    const fold = foldFromSpend({
      spend: read({ cost: { usdMicros: 9_000, unpricedCalls: 1, why: 'no price' } }),
      model: undefined,
    });
    expect(fold.usage).toMatchObject({
      kind: 'usage',
      floor: true,
      usage: { pricingModel: null, costUsdMicros: 9_000 },
    });
  });

  it('stores a total of 0 dollars, with no gap, for a ferret whose every request was turned away before a model ran', () => {
    const nothing = read({
      calls: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      cost: { usdMicros: 0, unpricedCalls: 0 },
    });
    const { usage, activity } = foldFromSpend({ spend: nothing, model: undefined, turnedAway: true });
    expect(usage).toEqual({
      kind: 'usage',
      usage: {
        pricingModel: null,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        cacheWrite5mInputTokens: null,
        cacheWrite1hInputTokens: null,
        reasoningTokens: null,
        costUsdMicros: 0,
      },
    });
    expect(activity).toEqual({ activeDurationMs: null, turns: 1 });
    // Never for a read that is a floor, and never against requests that are on record.
    const partial = foldFromSpend({
      spend: { ...nothing, status: 'partial', note: 'a floor' },
      model: undefined,
      toEnd: true,
      turnedAway: true,
    });
    expect(partial.usage).toEqual({ kind: 'refused', reason: 'no_usage_evidence' });
    expect(foldFromSpend({ spend: read(), model: undefined, turnedAway: true }).usage).toMatchObject({
      usage: { costUsdMicros: 41_250 },
    });
  });

  it('refuses what the fold did not read to its end, instead of storing a floor or a zero', () => {
    const refused = (whole: Parameters<typeof foldFromSpend>[0]) => {
      const fold = foldFromSpend(whole);
      return fold.usage.kind === 'refused' ? fold.usage.reason : 'stored';
    };
    expect(refused(undefined)).toBe('transcript_unresolved');
    expect(refused({ spend: { status: 'pending', note: 'later' }, model: undefined })).toBe('transcript_unresolved');
    expect(refused({ spend: { status: 'unreadable', note: 'gone' }, model: undefined })).toBe('transcript_unreadable');
    expect(refused({ spend: { ...read(), status: 'partial' as const }, model: undefined })).toBe(
      'transcript_unreadable',
    );
    expect(refused({ spend: read({ calls: 0 }), model: undefined })).toBe('no_usage_evidence');
    // A fold that cannot split the cache writes from the input is not guessed at.
    const { cacheWriteInputTokens: _write, ...unsplit } = read();
    expect(refused({ spend: unsplit, model: undefined })).toBe('ambiguous_token_accounting');
  });
});

describe('a read to its end whose figures are a floor', () => {
  const floor = (over: Partial<Measured> = {}): Measured => ({ ...read(over), status: 'partial', note: 'a floor' });
  it('says that every token is there only when just the price is in doubt, else requests may be missing', () => {
    const whole = (given: Parameters<typeof foldFromSpend>[0]) => {
      const { usage } = foldFromSpend(given);
      return usage.kind === 'usage' ? [usage.floor === true, usage.wholeTokens === true] : usage.reason;
    };
    const model = 'claude-opus-5';
    const some = { usdMicros: 9_000, unpricedCalls: 1, why: 'no split' };
    const noSplit = { ...floor(), note: INCOMPLETE_USAGE_NOTE };
    // The whole transcript was read and one request has no price: its tokens are counted.
    expect(whole({ spend: read({ cost: some }), model })).toEqual([true, true]);
    // A tool's report states every token and no split of its cache writes.
    expect(whole({ spend: noSplit, model, toEnd: true, toolReport: true })).toEqual([true, true]);
    // The same words about a transcript mean a request that could not be read; an earlier conversation and a last line still coming too.
    expect(whole({ spend: noSplit, model, toEnd: true })).toEqual([true, false]);
    expect(whole({ spend: floor(), model, toEnd: true, toolReport: true })).toEqual([true, false]);
    expect(whole({ spend: noSplit, model, toEnd: true, toolReport: true, again: true })).toEqual([true, false]);
    expect(whole({ spend: read(), model })).toEqual([false, false]);
  });
  it('still makes a row, stamped as a floor, with the dollars that ARE known kept ("at least", never nothing)', () => {
    const fold = foldFromSpend({ spend: floor(), model: 'claude-opus-5', toEnd: true });
    expect(fold).toMatchObject({
      usage: {
        kind: 'usage',
        floor: true,
        usage: { inputTokens: 300, cachedInputTokens: 1_000, cacheWriteInputTokens: 3_000, costUsdMicros: 41_250 },
      },
      activity: { turns: 1 },
    });
  });
  it('keeps what is known when some requests have no price, and says unknown when none has', () => {
    const some = foldFromSpend({
      spend: floor({ cost: { usdMicros: 30_000, unpricedCalls: 1 } }),
      model: undefined,
      toEnd: true,
    });
    expect(some.usage).toMatchObject({ kind: 'usage', floor: true, usage: { costUsdMicros: 30_000 } });
    const none = foldFromSpend({
      spend: floor({ cost: { usdMicros: 0, unpricedCalls: 2 } }),
      model: undefined,
      toEnd: true,
    });
    expect(none.usage).toMatchObject({ kind: 'usage', floor: true, usage: { costUsdMicros: null } });
  });
  it('is no floor on an exact read in which every request is priced', () => {
    expect(foldFromSpend({ spend: read(), model: 'claude-opus-5' }).usage).not.toHaveProperty('floor');
  });
  it('is refused when the read stopped short (not read to its end)', () => {
    expect(foldFromSpend({ spend: floor(), model: 'claude-opus-5' }).usage).toEqual({
      kind: 'refused',
      reason: 'transcript_unreadable',
    });
  });
});

describe('what a read says beyond its figures', () => {
  const partial = (over: Partial<Measured> = {}): Measured => ({ ...read(over), status: 'partial', note: 'paused' });
  it('keeps the known dollars of an EXACT read with some requests unpriced, as a floor', () => {
    const fold = foldFromSpend({ spend: read({ cost: { usdMicros: 1_140_000, unpricedCalls: 1 } }), model: undefined });
    expect(fold.usage).toMatchObject({ kind: 'usage', floor: true, usage: { costUsdMicros: 1_140_000 } });
  });
  it('leaves the dollars unknown only when no request has a price', () => {
    const fold = foldFromSpend({ spend: read({ cost: { usdMicros: 0, unpricedCalls: 2 } }), model: undefined });
    expect(fold.usage).toMatchObject({ kind: 'usage', usage: { costUsdMicros: null } });
    expect(fold.usage).not.toHaveProperty('floor');
  });
  it('names the model that has no price beside the known dollars', () => {
    const why = 'no price for mystery-1 in the rate catalog at that time';
    const fold = foldFromSpend({
      spend: read({ cost: { usdMicros: 9_000, unpricedCalls: 1, why } }),
      model: undefined,
    });
    expect(fold.usage).toMatchObject({
      floor: true,
      usage: { costUsdMicros: 9_000, unpriced: { model: 'mystery-1', reason: 'unknown_pricing_model' } },
    });
    const exact = foldFromSpend({ spend: read(), model: 'claude-opus-5' });
    expect(exact.usage.kind === 'usage' ? exact.usage.usage : {}).not.toHaveProperty('unpriced');
  });
  it('never says "at least $0": a floor with no known dollar is unknown', () => {
    for (const spend of [
      read({ cost: { usdMicros: 0, unpricedCalls: 1 } }),
      partial({ cost: { usdMicros: 0, unpricedCalls: 0 } }),
    ])
      expect(foldFromSpend({ spend, model: undefined, toEnd: true }).usage).toMatchObject({
        kind: 'usage',
        usage: { costUsdMicros: null },
      });
    // An exact read of a free model is a real zero.
    expect(
      foldFromSpend({ spend: read({ cost: { usdMicros: 0, unpricedCalls: 0 } }), model: 'free' }).usage,
    ).toMatchObject({
      usage: { costUsdMicros: 0 },
    });
  });
  it('makes a floor to be read again from a pause at a record that was not whole', () => {
    const fold = foldFromSpend({ spend: partial(), model: undefined, toEnd: true, again: true });
    expect(fold.usage).toMatchObject({ kind: 'usage', floor: true, again: true });
  });
  it('leaves the prompts of a tool report unknown: its turns are the ferret’s own counter', () => {
    expect(foldFromSpend({ spend: read({ turns: 1 }), model: undefined, toolReport: true }).activity.turns).toBeNull();
    expect(foldFromSpend({ spend: read({ turns: 3 }), model: undefined }).activity.turns).toBe(3);
  });
});
