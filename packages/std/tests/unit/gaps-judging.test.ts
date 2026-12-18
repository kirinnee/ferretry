import { describe, expect, it } from 'bun:test';
import { GapTally, gapsOf, gapsOfRepeated, holdProblems, percentileOf } from '../../testing/gaps.ts';

/** The perf tier's one verdict on event-loop holds: a p99 of at least 101 gaps, plus a loose ceiling, never a bare max. */
describe('holdProblems', () => {
  const calm = (n: number): number[] => Array.from({ length: n }, () => 2);

  it('should hold when 101 gaps are calm', () => {
    expect(holdProblems(calm(101), 60)).toEqual([]);
  });

  it('should ignore ONE slow gap among 101 (the interruption a p99 is for)', () => {
    expect(holdProblems([...calm(100), 59.9], 60)).toEqual([]);
    expect(holdProblems([...calm(100), 300], 60)).toEqual([]);
  });

  it('should allow two gaps over the budget and fail the third', () => {
    expect(holdProblems([...calm(400), 80, 90], 60)).toEqual([]);
    expect(holdProblems([...calm(400), 80, 90, 70], 60)).toEqual(['3 gaps are over 60 ms, at most 2 may be']);
  });

  it('should fail a lone stall at ten times the budget whatever the p99 says', () => {
    expect(holdProblems([...calm(400), 600], 60)).toEqual(['the worst gap 600.0 ms reaches 600 ms (10x the budget)']);
  });

  it('should fail a p99 over the budget', () => {
    const slow = [...calm(100), ...Array.from({ length: 5 }, () => 70)];
    expect(holdProblems(slow, 60)).toEqual([
      'p99 gap 70.0 ms is not under 60 ms',
      '5 gaps are over 60 ms, at most 2 may be',
    ]);
  });

  it('should say a p99 of fewer than 101 gaps is not a percentile', () => {
    expect(holdProblems(calm(100), 60)).toEqual([
      'only 100 gaps, a p99 needs 101: repeat the work until there are enough',
    ]);
    expect(holdProblems(calm(11), 60, 11)).toEqual([]);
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
    expect(tally.problems(100)).toEqual(['the worst gap 1500.0 ms reaches 1000 ms (10x the budget)']);
  });

  it('should read the p99 from the kept samples once enough of them are slow', () => {
    const tally = new GapTally(1);
    for (let i = 0; i < 100; i += 1) tally.add(0.5);
    for (let i = 0; i < 100; i += 1) tally.add(70);
    expect(tally.percentile(0.99)).toBe(70);
    expect(tally.problems(60)).toEqual([
      'p99 gap 70.0 ms is not under 60 ms',
      '100 gaps are over 60 ms, at most 2 may be',
    ]);
    expect(tally.describe(60)).toBe('200 gaps, p99 70.0 ms, 100 over 60 ms, worst 70.0 ms');
  });

  it('should say an empty tally has too few gaps', () => {
    expect(new GapTally(1).problems(60)).toEqual([
      'only 0 gaps, a p99 needs 101: repeat the work until there are enough',
    ]);
  });
});
