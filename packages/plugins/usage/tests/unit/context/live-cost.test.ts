import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { ContextAnalysis } from '../../../contract/index.ts';
import { liveCostOf } from '../../../daemon/lib/context/live-cost.ts';

const analysis = (patch: Partial<ContextAnalysis> = {}, calls = 3): ContextAnalysis =>
  ({
    partial: null,
    kpis: { calls, cost: { usdMicros: 710_000, unpricedCalls: 0 } },
    ...patch,
  }) as unknown as ContextAnalysis;

const analyzerOf = (answer: () => ContextAnalysis | Promise<ContextAnalysis>) => {
  const asked: unknown[][] = [];
  return {
    asked,
    analyzer: {
      analyze: async (...args: unknown[]) => {
        asked.push(args);
        return await answer();
      },
    } as never,
  };
};

describe('what a ferret still running has cost so far', () => {
  test('is the cost the Context view shows for that ferret: one analysis of the ferret alone, from the cache', async () => {
    const { analyzer, asked } = analyzerOf(() => analysis());
    expect(await liveCostOf(analyzer, 'lead')).toEqual({ usdMicros: 710_000, unpricedCalls: 0 });
    expect(asked[0]?.slice(0, 2)).toEqual(['lead', 'self']);
    expect(asked[0]?.[2]).toMatchObject({ fresh: false });
    const options = asked[0]?.[2] as { mayRead: (id: string) => boolean };
    expect(options.mayRead('anyone')).toBe(true);
  });

  test('keeps the unpriced calls and the reason a price is missing', async () => {
    const cost = { usdMicros: 0, unpricedCalls: 3, why: 'No price is known for gpt-x.' };
    const { analyzer } = analyzerOf(() => analysis({ kpis: { calls: 3, cost } as never }));
    expect(await liveCostOf(analyzer, 'lead')).toEqual(cost);
  });

  test('says a cut read is only part of the transcript, after any reason it already had', async () => {
    const partial = { why: 'Stopped after 20 s.', readFerrets: 0, ofFerrets: 1 };
    const cut = await liveCostOf(analyzerOf(() => analysis({ partial })).analyzer, 'lead');
    expect(cut).toEqual({
      usdMicros: 710_000,
      unpricedCalls: 0,
      why: 'Only part of the transcript is read so far: Stopped after 20 s.',
    });
    const both = await liveCostOf(
      analyzerOf(() =>
        analysis({ partial, kpis: { calls: 3, cost: { usdMicros: 1, unpricedCalls: 1, why: 'No price.' } } as never }),
      ).analyzer,
      'lead',
    );
    expect(both?.why).toBe('No price. Only part of the transcript is read so far: Stopped after 20 s.');
  });

  test('is undefined, never zero, when there is nothing to read, the ferret is unknown or the daemon is busy', async () => {
    expect(await liveCostOf(analyzerOf(() => analysis({}, 0)).analyzer, 'lead')).toBeUndefined();
    const refused = analyzerOf(() => {
      throw new ApiError(404, 'no ferret', 'not_found');
    });
    expect(await liveCostOf(refused.analyzer, 'ghost')).toBeUndefined();
    const busy = analyzerOf(() => Promise.reject(new ApiError(429, 'busy', 'context_busy')));
    expect(await liveCostOf(busy.analyzer, 'lead')).toBeUndefined();
  });
});
