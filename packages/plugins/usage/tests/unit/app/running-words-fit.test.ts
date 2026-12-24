/**
 * NO JUMPING, in the words: every state of the "Running now" line, with the largest numbers, is short enough to take TWO lines on a
 * 360 px phone, so a ferret changing state (not counted yet, started before the period, in the numbers) moves nothing under it. A real
 * Chrome measured it: 80 characters fit in two lines at 360 px (92 at 390 px); the states below were measured at both widths (145
 * states, worst 2 lines) in the pull request. This test holds the characters, and the exact words of the states a person meets first.
 */
import { describe, expect, it } from 'bun:test';
import {
  LINE_FITS,
  type RunningCounts,
  type RunningNow,
  runningNowLine,
} from '../../../app/features/analytics/running-now.ts';

const counts = (inBars: number, before: number, rest: number, notCounted: number): RunningCounts => ({
  counting: 1,
  plain: [],
  names: ['this machine'],
  running: inBars + before + rest + notCounted,
  counted: inBars + before + rest,
  notCounted,
  outside: before + rest,
  before,
  ending: 0,
});
const now = (ferrets: number, usdMicros: number | null, atLeastCost = false): RunningNow => ({
  ferrets,
  atLeastFerrets: false,
  usdMicros,
  atLeastCost,
  silent: [],
});
const line = (c: RunningCounts, usdMicros: number | null, atLeast = false): string =>
  runningNowLine(now(c.running, usdMicros, atLeast), 1, c);

describe('usage#0 the running line fits in two lines in every state', () => {
  const costs: readonly [string, number | null, boolean][] = [
    ['$0.12', 120_000, false],
    ['$9.99', 9_990_000, false],
    ['$10.00', 10_000_000, false],
    ['At least $1,234.56', 1_234_560_000, true],
    ['unknown', null, false],
  ];

  it('no state of 1, 2, 3 or 99 ferrets, with the largest numbers, is longer than the characters two lines of a 360 px phone take', () => {
    let measured = 0;
    for (const R of [1, 2, 3, 99]) {
      const states: [number, number, number, number][] = [
        [R, 0, 0, 0],
        [0, R, 0, 0],
        [0, 0, 0, R],
        [0, 0, R, 0],
        ...(R >= 2
          ? ([
              [R - 1, 1, 0, 0],
              [R - 1, 0, 0, 1],
              [0, R - 1, 0, 1],
            ] as [number, number, number, number][])
          : []),
        ...(R >= 3
          ? ([
              [R - 2, 1, 0, 1],
              [R - 3, 1, 1, 1],
            ] as [number, number, number, number][])
          : []),
        ...(R === 99 ? ([[40, 30, 10, 19]] as [number, number, number, number][]) : []),
      ];
      for (const [i, b, r, n] of states) {
        for (const [label, micros, atLeast] of costs) {
          const text = line(counts(i, b, r, n), micros, atLeast);
          measured += 1;
          expect({
            state: `${String(R)} ${String([i, b, r, n])} ${label}`,
            long: text.length > LINE_FITS,
            text,
          }).toEqual({
            state: `${String(R)} ${String([i, b, r, n])} ${label}`,
            long: false,
            text,
          });
        }
      }
    }
    expect(measured).toBeGreaterThan(100);
  });

  it('says the same true thing in every state, the cost never 0 when unknown', () => {
    expect(line(counts(0, 1, 0, 0), 120_000)).toBe('1 ferret running, started before this period. ~$0.12 so far.');
    // never "in the numbers below" (the boxes lag the line by up to a minute); a ferret that is in them says only that they follow
    expect(line(counts(2, 0, 0, 0), 120_000)).toBe(
      '2 ferrets running, ~$0.12 so far. The numbers below follow within a minute.',
    );
    expect(line(counts(0, 0, 0, 1), null)).toBe('1 ferret running, not counted yet. Cost not known yet.');
    // two or more with none counted: "none counted yet" (not "both" / "all not counted yet", which read crooked)
    expect(line(counts(0, 0, 0, 3), null)).toBe('3 ferrets running, none counted yet. Cost not known yet.');
    expect(line(counts(40, 30, 10, 19), 1_234_560_000, true)).toBe(
      '99 ferrets running, 59 not in the numbers. At least ~$1,234.56 so far.',
    );
    expect(line(counts(1, 0, 0, 1), 9_990_000)).toBe('2 ferrets running, 1 not counted yet. ~$9.99 so far.');
    expect(line(counts(1, 0, 0, 1), 10_000_000)).toBe('2 ferrets running, 1 not counted yet. ~$10.00 so far.');
  });
});
