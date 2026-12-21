import { describe, expect, test } from 'bun:test';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import {
  emptyFold,
  type FerretFold,
  KEPT_WINDOW_KEYS,
  WINDOW_BUCKET_MS,
  WINDOW_SPAN_MS,
} from '../../../daemon/lib/context/fold-state.ts';
import { buildLiveCost } from '../../../daemon/lib/context/live-cost.ts';
import { floorWindows, rollWindows } from '../../../daemon/lib/context/rolling.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { CATALOG, T0, usage } from '../../support/context-fixtures.ts';

const MINUTE = 60;
const HOUR = 3_600;
const run = (events: readonly ContextEvent[], fold: FerretFold = emptyFold()): FerretFold => {
  foldEvents(fold, events, CATALOG);
  return fold;
};
const nowAt = (seconds: number): number => T0 + seconds * 1_000;

// `usage()` prices at sonnet-x: 100 uncached in (3 $/M) + 9 000 cached (0.3 $/M) + 200 out (15 $/M) = 6 000 micros... see CALL.
const CALL = 6_000;

describe('the cost windows a fold keeps, per 15-minute bucket and model', () => {
  test('sum calls into the last hour, day and week by when each one ran', () => {
    // Arrange: a call 3 days ago, one 5 hours ago, two 20 minutes ago.
    const fold = run([
      usage(0, { messageId: 'a' }),
      usage(3 * 24 * HOUR - 5 * HOUR, { messageId: 'b' }),
      usage(3 * 24 * HOUR - 20 * MINUTE, { messageId: 'c' }),
      usage(3 * 24 * HOUR - 19 * MINUTE, { messageId: 'd' }),
    ]);

    // Act
    const rolled = rollWindows(fold.windows, nowAt(3 * 24 * HOUR));

    // Assert
    expect(rolled['1h'].get('sonnet-x')).toEqual({ usdMicros: 2 * CALL, calls: 2, unpricedCalls: 0 });
    expect(rolled['24h'].get('sonnet-x')).toEqual({ usdMicros: 3 * CALL, calls: 3, unpricedCalls: 0 });
    expect(rolled['7d'].get('sonnet-x')).toEqual({ usdMicros: 4 * CALL, calls: 4, unpricedCalls: 0 });
  });

  test('keep each model apart, and count a call with no price without making up a cost for it', () => {
    // Arrange
    const fold = run([usage(0, { messageId: 'a' }), usage(1, { messageId: 'b', model: 'mystery-1' })]);

    // Act
    const rolled = rollWindows(fold.windows, nowAt(2 * MINUTE))['1h'];

    // Assert
    expect(rolled.get('sonnet-x')).toEqual({ usdMicros: CALL, calls: 1, unpricedCalls: 0 });
    expect(rolled.get('mystery-1')).toEqual({ usdMicros: 0, calls: 1, unpricedCalls: 1 });
  });

  test('replace a request a later record repeats instead of counting it twice', () => {
    // Arrange: the same reply written twice as it grew.
    const fold = run([usage(0, { messageId: 'a', output: 100 }), usage(1, { messageId: 'a', output: 200 })]);

    // Act
    const rolled = rollWindows(fold.windows, nowAt(2 * MINUTE))['1h'];

    // Assert
    expect(rolled.get('sonnet-x')).toEqual({ usdMicros: CALL, calls: 1, unpricedCalls: 0 });
    expect(Object.keys(fold.windows)).toHaveLength(1);
  });

  test('leave a call that came with the conversation, or has an incomplete record, out of every window', () => {
    // Arrange
    const fold = emptyFold();
    fold.spendFromOffset = 5_000;
    run([usage(0, { messageId: 'copied', offset: 10 }), usage(1, { messageId: 'own', offset: 6_000 })], fold);

    // Act
    const rolled = rollWindows(fold.windows, nowAt(2 * MINUTE))['1h'];

    // Assert
    expect(rolled.get('sonnet-x')).toEqual({ usdMicros: CALL, calls: 1, unpricedCalls: 0 });
  });

  test('drop buckets older than a week, and say so when too many buckets would be kept', () => {
    // Arrange: one call, then one 8 days later.
    const aged = run([usage(0, { messageId: 'a' }), usage(8 * 24 * HOUR, { messageId: 'b' })]);
    // Assert
    expect(Object.keys(aged.windows)).toHaveLength(1);
    expect(WINDOW_SPAN_MS).toBe(7 * 24 * HOUR * 1_000);

    // Arrange: two models in every bucket of six days: more cells than are kept.
    const wide = emptyFold();
    const buckets = 6 * 24 * 4;
    const events = Array.from({ length: buckets * 2 }, (_, index) =>
      usage(((index >> 1) * WINDOW_BUCKET_MS) / 1_000, {
        messageId: `m${String(index)}`,
        model: index % 2 === 0 ? 'sonnet-x' : 'opus-x',
      }),
    );
    run(events, wide);
    // Assert
    expect(Object.keys(wide.windows)).toHaveLength(KEPT_WINDOW_KEYS);
    expect(wide.windowsEvictedThrough).toBeDefined();
  });

  test('say WHICH windows lost calls to the cap: the week reaches back past the evicted cells, the day does not', () => {
    // Arrange: the same fixture; the oldest 128 cells (the first 64 buckets, about 16 hours of a six-day run) were dropped.
    const wide = emptyFold();
    const events = Array.from({ length: 6 * 24 * 4 * 2 }, (_, index) =>
      usage(((index >> 1) * WINDOW_BUCKET_MS) / 1_000, {
        messageId: `m${String(index)}`,
        model: index % 2 === 0 ? 'sonnet-x' : 'opus-x',
      }),
    );
    run(events, wide);
    const now = nowAt(6 * 24 * HOUR);

    // Act + Assert
    expect(floorWindows(wide.windowsEvictedThrough, now)).toEqual(['7d']);
    expect(floorWindows(undefined, now)).toEqual([]);
  });

  test('reach the cost response: the week of a capped session is a floor on the session, the lead, the model and the whole', () => {
    // Arrange: a session read from the capped fold
    const wide = emptyFold();
    run(
      Array.from({ length: 6 * 24 * 4 * 2 }, (_, index) =>
        usage(((index >> 1) * WINDOW_BUCKET_MS) / 1_000, {
          messageId: `m${String(index)}`,
          model: index % 2 === 0 ? 'sonnet-x' : 'opus-x',
        }),
      ),
      wide,
    );
    const lead = { id: 'lead', name: 'lead', harness: 'claude-code', state: 'working', login: 'login-a' } as never;

    // Act
    const cost = buildLiveCost({
      ferrets: [lead],
      spend: new Map([
        [
          'lead',
          {
            status: 'read' as const,
            turns: 1,
            calls: wide.totals.calls,
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
            cost: { usdMicros: wide.totals.costMicros, unpricedCalls: 0 },
          },
        ],
      ]),
      windowsOf: () => ({ windows: wide.windows, evictedThrough: wide.windowsEvictedThrough as number }),
      nowMs: nowAt(6 * 24 * HOUR),
      mayRead: () => true,
    });

    // Assert: the 7-day figure is a floor everywhere it is summed, the shorter windows are not, and the run total is whole
    expect(cost.sessions[0]?.floor).toEqual(['7d']);
    expect(cost.floor).toEqual(['7d']);
    expect(cost.leads[0]?.floor).toEqual(['7d']);
    expect(cost.models.every(row => row.floor?.join() === '7d')).toBe(true);
    expect(cost.logins[0]?.floor).toEqual(['7d']);
    expect(cost.sessions[0]?.total?.calls).toBe(wide.totals.calls);
    expect(cost.coverage.why).toContain('last 7d is a floor');
  });
});

describe('the week boundary: one rule for what is kept and what is read', () => {
  test('a call still inside the seven days is kept when the latest call is part-way into its bucket', () => {
    // Arrange: the latest call is 10 minutes into a bucket; the first call is 7 d - 7 min before it: inside the week, in the
    // first bucket the reader counts (the reader rounds the edge OUT to the bucket).
    const latest = 7 * 24 * HOUR + 10 * MINUTE;
    const fold = run([usage(3 * MINUTE, { messageId: 'edge' }), usage(latest, { messageId: 'latest' })]);

    // Act
    const rolled = rollWindows(fold.windows, nowAt(latest))['7d'];

    // Assert
    expect(rolled.get('sonnet-x')).toEqual({ usdMicros: 2 * CALL, calls: 2, unpricedCalls: 0 });
  });

  test('a bucket wholly before the reader’s edge is dropped', () => {
    // Arrange: the call is in the bucket just before the reader's first bucket.
    const latest = 7 * 24 * HOUR + 10 * MINUTE;
    const fold = run([usage(-MINUTE, { messageId: 'out' }), usage(latest, { messageId: 'latest' })]);

    // Act
    const rolled = rollWindows(fold.windows, nowAt(latest))['7d'];

    // Assert: the old call is in neither the cells nor the sum
    expect(rolled.get('sonnet-x')).toEqual({ usdMicros: CALL, calls: 1, unpricedCalls: 0 });
    expect(Object.keys(fold.windows)).toHaveLength(1);
  });

  test('prune and read share one edge for every offset inside a bucket', () => {
    for (let offset = 0; offset < 15; offset += 1) {
      // Arrange: the first call is at the very start of the first bucket the reader keeps.
      const latest = 7 * 24 * HOUR + offset * MINUTE + 59;
      const fold = run([usage(0, { messageId: 'first' }), usage(latest, { messageId: 'latest' })]);

      // Act
      const rolled = rollWindows(fold.windows, nowAt(latest))['7d'].get('sonnet-x');

      // Assert
      expect(rolled?.calls).toBe(2);
    }
  });
});
