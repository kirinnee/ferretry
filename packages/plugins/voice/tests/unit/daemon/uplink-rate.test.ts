import { describe, expect, test } from 'bun:test';
import { UNIT_MS } from '../../../contract/index.ts';
import { UplinkRate } from '../../../daemon/lib/stream/units.ts';

/**
 * THE UPLINK ALLOWANCE IS A BACKLOG (PR 4015 round 1, blocker 5): 640 seeded bursty deliveries of an honest real-time phone are
 * never closed, and the same stalls over a phone sending at twice real time always are, inside 15 s.
 */

/** A small seeded generator, so a failure names its run. */
const seeded = (seed: number): (() => number) => {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

/** The arrival times of units sent `everyMs` apart for `forMs`, with random stalls (each under 5 s) delivering what they held at once. */
const arrivals = (run: number, everyMs: number, forMs: number): readonly number[] => {
  const random = seeded(run + 1);
  const stalls: { readonly from: number; readonly until: number }[] = [];
  for (let at = random() * 4_000; at < forMs; ) {
    const length = random() * 4_900;
    stalls.push({ from: at, until: at + length });
    at += length + random() * 8_000;
  }
  const times: number[] = [];
  for (let sent = 0; sent < forMs; sent += everyMs) {
    const stall = stalls.find(each => sent >= each.from && sent < each.until);
    times.push(stall === undefined ? sent : stall.until);
  }
  return times;
};

/** The time of the first unit the limiter refuses, or `undefined` when it takes them all. */
const firstClose = (times: readonly number[]): number | undefined => {
  const rate = new UplinkRate();
  return times.find(at => !rate.admit(at));
};

describe('the uplink allowance across 640 bursty deliveries', () => {
  test('a phone sending in real time is never closed, whatever its tunnel does', () => {
    const closed: number[] = [];
    for (let run = 0; run < 640; run += 1)
      if (firstClose(arrivals(run, UNIT_MS, 120_000)) !== undefined) closed.push(run);
    expect(closed).toEqual([]);
  });

  test('a phone sending at twice real time is always closed, inside 15 s', () => {
    const open: number[] = [];
    for (let run = 0; run < 640; run += 1) {
      const at = firstClose(arrivals(run, UNIT_MS / 2, 120_000));
      if (at === undefined || at > 15_000) open.push(run);
    }
    expect(open).toEqual([]);
  });
});
