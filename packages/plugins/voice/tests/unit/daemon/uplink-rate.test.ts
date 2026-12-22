import { describe, expect, test } from 'bun:test';
import { PRE_ROLL_UNITS, UNIT_MS } from '../../../contract/index.ts';
import { UplinkRate } from '../../../daemon/lib/stream/units.ts';

/**
 * THE UPLINK ALLOWANCE IS ONE RULE (PR 4015 rounds 1 and 2): 640 seeded bursty deliveries of an honest real-time phone are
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

/**
 * HONEST SURPLUS IS FORGIVEN (PR 4015 round 3). Under the phone's own voice the microphone sends silence in real time and keeps the
 * last 600 ms, which a barge-in sends ON TOP: those units are marked, and audio clocks drift. Neither may ever close a call.
 */
interface Arrival {
  readonly at: number;
  readonly preRoll?: boolean;
}

/** A real-time phone for `forMs`, one unit every `everyMs`, with a marked pre-roll on top every `bargeEveryMs`. */
function* phone(forMs: number, options: { everyMs?: number; bargeEveryMs?: number } = {}): Generator<Arrival> {
  const { everyMs = UNIT_MS, bargeEveryMs } = options;
  let barge = bargeEveryMs ?? Number.POSITIVE_INFINITY;
  for (let count = 0; count * everyMs < forMs; count += 1) {
    const at = count * everyMs;
    if (at >= barge) {
      barge += bargeEveryMs ?? 0;
      for (let index = 0; index < PRE_ROLL_UNITS; index += 1) yield { at, preRoll: true };
    }
    yield { at };
  }
}

/** When the first unit was refused, or `undefined` when the limiter took them all. */
const closedAt = (units: Iterable<Arrival>): number | undefined => {
  const rate = new UplinkRate();
  for (const unit of units) if (!rate.admit(unit.at, unit.preRoll)) return unit.at;
  return undefined;
};

const MINUTE = 60_000;

describe('honest surplus never closes a call', () => {
  test('a barge-in every 3 s for 20 min', () => {
    expect(closedAt(phone(20 * MINUTE, { bargeEveryMs: 3_000 }))).toBeUndefined();
  });

  test('a barge-in every 60 s for 2 h', () => {
    expect(closedAt(phone(120 * MINUTE, { bargeEveryMs: MINUTE }))).toBeUndefined();
  });

  test('barge-ins delivered through a tunnel that stalls, across 64 seeded runs', () => {
    const closed: number[] = [];
    for (let run = 0; run < 64; run += 1) {
      const times = arrivals(run, UNIT_MS, 120_000);
      const units = times.flatMap((at, index) =>
        index % 75 === 74
          ? [...Array.from({ length: PRE_ROLL_UNITS }, () => ({ at, preRoll: true })), { at }]
          : [{ at }],
      );
      if (closedAt(units) !== undefined) closed.push(run);
    }
    expect(closed).toEqual([]);
  });

  test('an audio clock 1000 ppm fast or slow for 4 h', () => {
    for (const ppm of [1_000, -1_000])
      expect(closedAt(phone(240 * MINUTE, { everyMs: UNIT_MS * (1 - ppm / 1_000_000) }))).toBeUndefined();
  });

  test('a 4.8 s stall delivered as one burst, over and over for 20 min', () => {
    const units = function* (): Generator<Arrival> {
      for (let from = 0; from < 20 * MINUTE; from += 4_800)
        for (let count = 0; count < 4_800 / UNIT_MS; count += 1) yield { at: from + 4_800 };
    };
    expect(closedAt(units())).toBeUndefined();
  });
});

/** The same units through a tunnel that holds everything until `until`, then delivers it at once. */
function* held(units: Iterable<Arrival>, until: number): Generator<Arrival> {
  for (const unit of units) yield { ...unit, at: Math.max(unit.at, until) };
}

/**
 * THE CATCH-UP AND THE PRE-ROLL ARE TWO BUDGETS (PR 4015 round 4): a stall that spends the slack leaves the pre-roll's own.
 */
describe('a pre-roll never spends the catch-up slack', () => {
  test('a 4.8 s stall at the start, then barge-ins at 3 s and 6 s', () => {
    expect(closedAt(held(phone(2 * MINUTE, { bargeEveryMs: 3_000 }), 4_800))).toBeUndefined();
  });

  test('a barge-in every second for 20 min', () => {
    expect(closedAt(phone(20 * MINUTE, { bargeEveryMs: 1_000 }))).toBeUndefined();
  });

  test('a barge-in every 2 s for 20 min behind a 4.8 s stall at the start', () => {
    expect(closedAt(held(phone(20 * MINUTE, { bargeEveryMs: 2_000 }), 4_800))).toBeUndefined();
  });

  test('a stall at the start just short of a silent phone, delivered as one burst', () => {
    // Round 6: the clock starts at the first arrival, so a 4.98 s opening stall delivers 125 units with no real time behind them.
    expect(closedAt(held(phone(MINUTE), 4_980))).toBeUndefined();
  });

  test('a 4.8 s stall at the start, then barge-ins at 11, 13 and 15 s that a slowdown delivers within 0.6 s of each other', () => {
    // Round 5: what is sent from 11 s to 15 s arrives, in order, between 14.44 s and 15 s.
    const late = (at: number): number => (at < 11_000 || at > 15_000 ? at : 14_440 + (at - 11_000) * 0.14);
    function* units(): Generator<Arrival> {
      for (let at = 0; at < MINUTE; at += UNIT_MS) {
        if (at === 11_000 || at === 13_000 || at === 15_000)
          for (let index = 0; index < PRE_ROLL_UNITS; index += 1) yield { at, preRoll: true };
        yield { at };
      }
    }
    const delivered = function* (): Generator<Arrival> {
      for (const unit of held(units(), 4_800)) yield { ...unit, at: late(unit.at) };
    };
    expect(closedAt(delivered())).toBeUndefined();
  });
});

describe('a sender that is really too fast is still closed', () => {
  test('2x within 7 s, 1.2x within 40 s, 1.05x within 10 min', () => {
    for (const [speed, within] of [
      [2, 7_000],
      [1.2, 40_000],
      [1.05, 10 * MINUTE],
    ] as const) {
      const at = closedAt(phone(20 * MINUTE, { everyMs: UNIT_MS / speed }));
      expect(at).toBeDefined();
      expect(at as number).toBeLessThanOrEqual(within);
    }
  });

  /** A sender at `speed` times real time that marks what `marks` says. */
  const marking = (speed: number, marks: (index: number) => boolean): readonly Arrival[] =>
    Array.from({ length: 30_000 }, (_, index) => ({ at: (index * UNIT_MS) / speed, preRoll: marks(index) }));

  test('marking every unit buys one pre-roll and no more: 1.2x is closed within 40 s', () => {
    const at = closedAt(marking(1.2, () => true));
    expect(at).toBeDefined();
    expect(at as number).toBeLessThanOrEqual(40_000);
  });

  test('the most a lying device can mark buys 1.6x at most: 1.7x is closed within 2 min', () => {
    // Pre-rolls of 15 marked and 1 unmarked, the most a cheat can mark without a longer run.
    const at = closedAt(marking(1.7, index => index % (PRE_ROLL_UNITS + 1) !== PRE_ROLL_UNITS));
    expect(at).toBeDefined();
    expect(at as number).toBeLessThanOrEqual(2 * MINUTE);
  });

  test('one run of marked units is free for the pre-roll size only, however long the call has been', () => {
    const rate = new UplinkRate();
    const forMs = 10 * MINUTE;
    for (let at = 0; at <= forMs; at += UNIT_MS) expect(rate.admit(at)).toBe(true);
    let admitted = 0;
    while (admitted < 10_000 && rate.admit(forMs, true)) admitted += 1;
    // 15 free, then the ordinary 150 of slack and the 30 that 0.2% of 10 min has forgiven.
    expect(admitted).toBeLessThanOrEqual(PRE_ROLL_UNITS + 150 + 31);
  });
});
