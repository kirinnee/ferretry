import { describe, expect, it } from 'bun:test';
import type { SessionSpend } from '../../../contract/index.ts';
import { foldFromSpend } from '../../../daemon/lib/analytics/spend-fold.ts';

/**
 * The Insights row's usage comes from Context's fold, the reader the budget, Context and the live cost count with. The review's
 * made-up session: two requests of two lines each (the fold counts a request once), under one prompt.
 */

const read = (over: Partial<Extract<SessionSpend, { status: 'read' }>> = {}): SessionSpend => ({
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

  it('leaves the cost unknown, never a floor, when any request had no price', () => {
    const fold = foldFromSpend({
      spend: read({ cost: { usdMicros: 9_000, unpricedCalls: 1, why: 'no price' } }),
      model: undefined,
    });
    expect(fold.usage).toMatchObject({ kind: 'usage', usage: { pricingModel: null, costUsdMicros: null } });
  });

  it('refuses what the fold did not read to its end, instead of storing a floor or a zero', () => {
    const refused = (whole: Parameters<typeof foldFromSpend>[0]) => {
      const fold = foldFromSpend(whole);
      return fold.usage.kind === 'refused' ? fold.usage.reason : 'stored';
    };
    expect(refused(undefined)).toBe('transcript_unresolved');
    expect(refused({ spend: { status: 'pending', note: 'later' }, model: undefined })).toBe('transcript_unresolved');
    expect(refused({ spend: { status: 'unreadable', note: 'gone' }, model: undefined })).toBe('transcript_unreadable');
    expect(refused({ spend: { ...read(), status: 'partial' }, model: undefined })).toBe('transcript_unreadable');
    expect(refused({ spend: read({ calls: 0 }), model: undefined })).toBe('no_usage_evidence');
    // A fold that cannot split the cache writes from the input is not guessed at.
    const { cacheWriteInputTokens: _write, ...unsplit } = read() as Extract<SessionSpend, { status: 'read' }>;
    expect(refused({ spend: unsplit as SessionSpend, model: undefined })).toBe('ambiguous_token_accounting');
  });
});
