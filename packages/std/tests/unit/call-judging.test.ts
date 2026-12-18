import { describe, expect, it } from 'bun:test';
import {
  callProblems,
  describeCalls,
  P90_CALLS,
  P99_CALLS,
  quantileForCalls,
  timeCalls,
  timeCallsSync,
} from '../../testing/gaps.ts';

/** The perf tier's one verdict on a one-sample test: a p99 of 101 calls (a p90 of 11 where a call is slow), plus the loose ceiling. */
describe('callProblems', () => {
  const quick = (n: number): number[] => Array.from({ length: n }, () => 2);

  it('should hold when 101 calls are quick', () => {
    expect(callProblems(quick(101), 100)).toEqual([]);
  });

  it('should ignore ONE slow call among 101 (a p99 drops it) and among 11 (a p90 drops it)', () => {
    expect(callProblems([...quick(100), 300], 100)).toEqual([]);
    expect(callProblems([...quick(10), 300], 100)).toEqual([]);
  });

  it('should fail a call at ten times the budget whatever the percentile says', () => {
    expect(callProblems([...quick(100), 1000], 100)).toEqual([
      'the slowest call 1000.0 ms reaches 1000 ms (10x the budget)',
    ]);
  });

  it('should allow two calls over the budget and fail the third', () => {
    expect(callProblems([...quick(400), 120, 130], 100)).toEqual([]);
    expect(callProblems([...quick(400), 120, 130, 140], 100)).toEqual(['3 calls are over 100 ms, at most 2 may be']);
  });

  it('should fail a percentile over the budget', () => {
    expect(callProblems([...quick(9), 150, 160], 100)).toEqual(['p90 call 150.0 ms is not under 100 ms']);
  });

  it('should say fewer than 11 calls is not a percentile, and 11 to 100 is a p90', () => {
    expect(callProblems(quick(10), 100)).toEqual(['only 10 calls, a p90 needs 11 and a p99 needs 101']);
    expect(quantileForCalls(P90_CALLS)).toBe(0.9);
    expect(quantileForCalls(100)).toBe(0.9);
    expect(quantileForCalls(P99_CALLS)).toBe(0.99);
    expect(quantileForCalls(10)).toBeUndefined();
  });

  it('should describe the calls for the log line', () => {
    expect(describeCalls([...quick(100), 300], 100)).toBe('101 calls, p99 2.0 ms, 1 over 100 ms, slowest 300.0 ms');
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
