import { describe, expect, test } from 'bun:test';
import { createPace, FAST_BELOW, PACE_PIECES, SLOW_ABOVE } from '../../../daemon/lib/stream/pace.ts';

describe('the measured speed of the reply voice', () => {
  test('nothing measured: no verdict, so a stream behaves as it always did', () => {
    const pace = createPace();
    expect(pace.slow()).toBeUndefined();
    expect(pace.ratio()).toBeUndefined();
    pace.note(500, 0);
    pace.note(Number.NaN, 1_000);
    expect(pace.slow()).toBeUndefined();
  });

  test('more than 0.9 s of work for a second of speech is slow; the numbers measured on the machines are on the right side', () => {
    const verdict = (workPerSecond: number): boolean | undefined => {
      const pace = createPace();
      pace.note(workPerSecond * 1_000, 1_000);
      return pace.slow();
    };
    expect(verdict(0.34)).toBe(false); // Intel, 4 processors, 3 threads
    expect(verdict(0.64)).toBe(false); // a 4-core ARM computer, 3 threads
    expect(verdict(0.93)).toBe(true); // a 4-core ARM computer, 2 threads: only just as fast as it is spoken
    expect(verdict(2.5)).toBe(true); // the WebAssembly engine
  });

  test('a margin: between the two edges the verdict stays what it was, so it does not flip at every piece', () => {
    const pace = createPace();
    pace.note(2_500, 1_000);
    expect(pace.slow()).toBe(true);
    // Four pieces at 0.8 bring the speed to 0.8: between FAST_BELOW and SLOW_ABOVE, still slow.
    for (let index = 0; index < PACE_PIECES; index += 1) pace.note(800, 1_000);
    expect(pace.ratio()).toBeCloseTo(0.8);
    expect(pace.slow()).toBe(true);
    // Below FAST_BELOW it is lifted, and it stays lifted at 0.8 again.
    for (let index = 0; index < PACE_PIECES; index += 1) pace.note(300, 1_000);
    expect(pace.ratio()).toBeLessThan(FAST_BELOW);
    expect(pace.slow()).toBe(false);
    for (let index = 0; index < PACE_PIECES; index += 1) pace.note(800, 1_000);
    expect(pace.slow()).toBe(false);
    expect(SLOW_ABOVE).toBeGreaterThan(FAST_BELOW);
  });

  test('the speed is read over the latest pieces, weighted by their sound: a long piece counts for more than a word', () => {
    const pace = createPace();
    pace.note(100, 100);
    pace.note(500, 10_000);
    expect(pace.ratio()).toBeCloseTo(600 / 10_100);
  });
});
