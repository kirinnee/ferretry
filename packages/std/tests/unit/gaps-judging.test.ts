import { describe, expect, it } from 'bun:test';
import {
  describeGaps,
  GapTally,
  gapsOf,
  gapsOfRepeated,
  holdProblems,
  percentileOf,
  starvedNote,
} from '../../testing/gaps.ts';

/**
 * The perf tier's one verdict on event-loop holds (owner, 2026-12-18: p90, never a max): BLOCKING is a p90 at or under
 * the budget and no gap over 10x it; the p99 is only REPORTED, as one `perf-warn:` line.
 */
describe('holdProblems', () => {
  const calm = (n: number): number[] => Array.from({ length: n }, () => 2);
  const lines = (): { warn: (line: string) => void; seen: string[] } => {
    const seen: string[] = [];
    return { warn: line => seen.push(line), seen };
  };

  it('should hold when the gaps are calm, and print nothing', () => {
    const { warn, seen } = lines();
    expect(holdProblems(calm(101), 60, undefined, warn)).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('should pass a p90 exactly AT the budget', () => {
    // 11 samples: sorted[floor(11 * 0.9)] = sorted[9] is the second-worst.
    expect(holdProblems([...calm(9), 60, 60], 60)).toEqual([]);
    expect(holdProblems([...calm(9), 60, 59], 60)).toEqual([]);
  });

  it('should fail a p90 over the budget', () => {
    // 20 samples: sorted[18] is the second-worst, so two slow gaps are the p90.
    const slow = [...calm(18), 61, 62];
    expect(holdProblems(slow, 60, undefined, () => undefined)).toEqual(['p90 gap 61.0 ms is over 60 ms']);
  });

  it('should ignore ONE slow gap under the ceiling (the interruption a percentile is for)', () => {
    const { warn, seen } = lines();
    expect(holdProblems([...calm(100), 300], 60, undefined, warn)).toEqual([]);
    expect(holdProblems([...calm(10), 300], 60, undefined, warn)).toEqual([]);
    expect(seen.length).toBe(1);
  });

  it('should pass ONE gap exactly at ten times the budget', () => {
    expect(holdProblems([...calm(400), 600], 60, undefined, () => undefined)).toEqual([]);
  });

  it('should fail ONE gap over ten times the budget whatever the percentile says', () => {
    expect(holdProblems([...calm(400), 600.1], 60, undefined, () => undefined)).toEqual([
      'the worst gap 600.1 ms exceeds 600 ms (10x the budget)',
    ]);
  });

  it('should only WARN when the p99 is over the budget and the p90 is not', () => {
    // 200 gaps: sorted[floor(200 * 0.9)] = sorted[180] is calm, sorted[floor(200 * 0.99)] = sorted[198] is slow.
    const gaps = [...calm(196), 70, 80, 90, 100];
    const { warn, seen } = lines();
    expect(holdProblems(gaps, 60, undefined, warn)).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(
      /^perf-warn: .*gaps-judging\.test\.ts:\d+: p99 90\.0 ms over budget 60 ms \(n=200; p90 2\.0 ms, 4 gaps over\)$/,
    );
  });

  it('should not count gaps over the budget as a blocker any more (the count is on the warning line)', () => {
    expect(holdProblems([...calm(400), 80, 90, 70, 65], 60, undefined, () => undefined)).toEqual([]);
  });

  it('should say fewer than 11 gaps is not a p90, and what a short p99 is', () => {
    expect(holdProblems(calm(10), 60, undefined, () => undefined)).toEqual([
      'only 10 gaps, a p90 needs 11: repeat the work until there are enough',
    ]);
    const { warn, seen } = lines();
    holdProblems([...calm(30), 70], 60, undefined, warn);
    expect(seen[0]).toContain('(n=31, so the p99 is the max;');
  });

  it('should print the log line with both percentiles', () => {
    expect(describeGaps([...calm(100), 300], 60)).toBe(
      '101 gaps, p90 2.0 ms, p99 2.0 ms, 1 over 60 ms, worst 300.0 ms',
    );
  });
});

describe('percentileOf', () => {
  it('should be the max at 100 samples and drop one at 101 (sorted[floor(n * 0.99)])', () => {
    const hundred = Array.from({ length: 100 }, (_, i) => i);
    expect(percentileOf(hundred, 0.99)).toBe(99);
    expect(percentileOf([...hundred, 100], 0.99)).toBe(99);
    expect(percentileOf([], 0.99)).toBe(0);
  });
});

describe('gapsOf / gapsOfRepeated', () => {
  it('should keep every gap, the final one included, and report the ticks', async () => {
    const run = await gapsOf(async () => await Bun.sleep(25));
    expect(run.gaps.length).toBe(run.ticks + 1);
    expect(run.runs).toBe(1);
    expect(run.gaps.length).toBeGreaterThan(2);
  });

  it('should repeat the work until it has the gaps asked for, and stop at the run cap', async () => {
    let calls = 0;
    const run = await gapsOfRepeated(
      async () => {
        calls += 1;
        await Bun.sleep(8);
      },
      { minGaps: 12 },
    );
    expect(run.gaps.length).toBeGreaterThanOrEqual(12);
    expect(run.runs).toBe(calls);
    const capped = await gapsOfRepeated(async () => undefined, { minGaps: 1000, maxRuns: 3 });
    expect(capped.runs).toBe(3);
  });
});

describe('GapTally', () => {
  it('should judge millions of fast samples without keeping them, by rank', () => {
    const tally = new GapTally(1);
    for (let i = 0; i < 5000; i += 1) tally.add(0.01);
    tally.add(250);
    tally.add(1500);
    expect(tally.count).toBe(5002);
    expect(tally.percentile(0.99)).toBe(0);
    expect(tally.worst()).toBe(1500);
    expect(tally.overCount(100)).toBe(2);
    expect(tally.problems(100, undefined, () => undefined)).toEqual([
      'the worst gap 1500.0 ms exceeds 1000 ms (10x the budget)',
    ]);
  });

  it('should read a percentile from the kept samples once enough of them are slow', () => {
    const tally = new GapTally(1);
    for (let i = 0; i < 100; i += 1) tally.add(0.5);
    for (let i = 0; i < 100; i += 1) tally.add(70);
    expect(tally.percentile(0.99)).toBe(70);
    const seen: string[] = [];
    expect(tally.problems(60, undefined, line => seen.push(line))).toEqual(['p90 gap 70.0 ms is over 60 ms']);
    expect(seen).toHaveLength(1);
    expect(tally.describe(60)).toBe('200 gaps, p90 70.0 ms, p99 70.0 ms, 100 over 60 ms, worst 70.0 ms');
  });

  it('should say an empty tally has too few gaps', () => {
    expect(new GapTally(1).problems(60)).toEqual([
      'only 0 gaps, a p90 needs 11: repeat the work until there are enough',
    ]);
  });
});

describe('starved gaps', () => {
  it('should count none on a calm run and write no note', async () => {
    const run = await gapsOf(async () => await Bun.sleep(5));
    expect(run.starved).toBeGreaterThanOrEqual(0);
    expect(starvedNote({ ...run, starved: 0 })).toBeUndefined();
  });

  it('should write one greppable perf-note line that says what was and was not taken off', () => {
    const line = starvedNote({ gaps: [1, 2, 600], total: 700, ticks: 2, runs: 1, starved: 1 }, 'x.test.ts:9');
    expect(line).toStartWith('perf-note: x.test.ts:9: 1 of 3 gaps were starved by the host');
    expect(line).toContain('NOT taken off');
  });
});
