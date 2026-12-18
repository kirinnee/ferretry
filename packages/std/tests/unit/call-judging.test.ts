import { describe, expect, it } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, P99_CALLS, timeCalls, timeCallsSync } from '../../testing/gaps.ts';

/** The perf tier's one verdict on a one-sample test: a p90 at or under the budget, nothing over 10x it, a p99 only reported. */
describe('callProblems', () => {
  const quick = (n: number): number[] => Array.from({ length: n }, () => 2);
  const quiet = (): void => undefined;

  it('should hold when 101 calls are quick, and print nothing', () => {
    const seen: string[] = [];
    expect(callProblems(quick(101), 100, line => seen.push(line))).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('should pass a p90 exactly AT the budget', () => {
    expect(callProblems([...quick(9), 100, 100], 100, quiet)).toEqual([]);
  });

  it('should fail a p90 over the budget', () => {
    expect(callProblems([...quick(9), 150, 160], 100, quiet)).toEqual(['p90 call 150.0 ms is over 100 ms']);
  });

  it('should ignore ONE slow call among 101 and among 11 (a p90 drops it) while it is under the ceiling', () => {
    expect(callProblems([...quick(100), 300], 100, quiet)).toEqual([]);
    expect(callProblems([...quick(10), 300], 100, quiet)).toEqual([]);
  });

  it('should pass ONE call exactly at ten times the budget', () => {
    expect(callProblems([...quick(100), 1000], 100, quiet)).toEqual([]);
  });

  it('should fail ONE call over ten times the budget whatever the percentile says', () => {
    expect(callProblems([...quick(100), 1000.1], 100, quiet)).toEqual([
      'the slowest call 1000.1 ms exceeds 1000 ms (10x the budget)',
    ]);
  });

  it('should only WARN when the p99 is over the budget (and the p90 is not), never block', () => {
    const calls = [...quick(196), 120, 130, 140, 150];
    const seen: string[] = [];
    expect(callProblems(calls, 100, line => seen.push(line))).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(
      /^perf-warn: .*call-judging\.test\.ts:\d+: p99 140\.0 ms over budget 100 ms \(n=200; p90 2\.0 ms, 4 calls over\)$/,
    );
  });

  it('should not count calls over the budget as a blocker any more', () => {
    expect(callProblems([...quick(400), 120, 130, 140], 100, quiet)).toEqual([]);
  });

  it('should say fewer than 11 calls is not a p90', () => {
    expect(callProblems(quick(10), 100, quiet)).toEqual([
      'only 10 calls, a p90 needs 11: repeat the call until there are enough',
    ]);
  });

  it('should describe the calls for the log line', () => {
    expect(describeCalls([...quick(100), 300], 100)).toBe(
      '101 calls, p90 2.0 ms, p99 2.0 ms, 1 over 100 ms, slowest 300.0 ms',
    );
  });
});

describe('timeCalls / timeCallsSync', () => {
  it('should time every call, hand each its index and return the last answer (101 by default)', async () => {
    const seen: number[] = [];
    const run = await timeCalls(async index => {
      seen.push(index);
      return index * 2;
    });
    expect(run.durations.length).toBe(P99_CALLS);
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(100);
    expect(run.last).toBe(200);
  });

  it('should time a synchronous call and take a call count', () => {
    const run = timeCallsSync(index => index + 1, P90_CALLS);
    expect(run.durations.length).toBe(P90_CALLS);
    expect(run.last).toBe(11);
    expect(run.durations.every(ms => ms >= 0)).toBe(true);
  });
});
