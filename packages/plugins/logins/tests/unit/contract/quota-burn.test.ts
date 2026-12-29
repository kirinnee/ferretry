/**
 * What is spent per hour and per day (`contract/quota-burn.ts`): only the climbs above the highest reading count; a refresh and a
 * lone odd low reading add nothing; points are weighed to one Ultra week; a login of unknown size is named, never guessed.
 * Every login name and every number here is invented; each expected sum is worked out by hand in the comment above its rows.
 */
import { describe, expect, it } from 'bun:test';
import { barsOf, barStarts, firstRead, fullDaysUsed, risesOf, weightedRises } from '../../../contract/quota-burn.ts';

const HOUR = 3_600_000;
/** An invented Pacific midnight (the viewer's zone below), 2026-12-10 00:00 PST. */
const DAY_ONE = Date.parse('2026-12-10T00:00:00-08:00');
const ZONE = 'America/Los_Angeles';

/** One reading an hour from `from`: the first is `start`, each next adds its step (a negative step is a fall). */
const hourly = (from: number, start: number, steps: readonly number[]) => {
  const rows = [{ at: from, used: start }];
  for (const [index, step] of steps.entries())
    rows.push({ at: from + (index + 1) * HOUR, used: (rows.at(-1)?.used ?? 0) + step });
  return rows;
};
const sum = (rises: readonly { readonly points: number }[]) => rises.reduce((total, rise) => total + rise.points, 0);

describe('risesOf', () => {
  it('counts a climb once: 10, 12, 12, 15 is 5 points', () => {
    expect(sum(risesOf(hourly(DAY_ONE, 10, [2, 0, 3])))).toBe(5);
    expect(risesOf(hourly(DAY_ONE, 10, []))).toEqual([]);
  });
  it('a lone odd low reading adds nothing, and the climb back is not counted twice', () => {
    // 80, 60, 80: nothing. 70, 60, 80: only the 10 above the highest (70).
    expect(risesOf(hourly(DAY_ONE, 80, [-20, 20]))).toEqual([]);
    expect(sum(risesOf(hourly(DAY_ONE, 70, [-10, 20])))).toBe(10);
  });
  it('a fall that two readings in a row agree on is a refresh: nothing for the fall, climbs after it count from the new low', () => {
    // 90, 20, 20, 26: the fall is no use; 20 to 26 is 6.
    expect(risesOf(hourly(DAY_ONE, 90, [-70, 0, 6])).map(rise => rise.points)).toEqual([6]);
  });
  it('a fall to a second low reading that is higher still counts the climb between them: 90, 20, 26 is 6 points', () => {
    expect(risesOf(hourly(DAY_ONE, 90, [-70, 6])).map(rise => rise.points)).toEqual([6]);
    expect(risesOf(hourly(DAY_ONE, 90, [-70, -5]))).toEqual([]);
  });
  it('a reset time that moves on is a refresh at once, even when the reading after it is not lower', () => {
    const week = 7 * 24 * HOUR;
    const reset = DAY_ONE + 10 * HOUR;
    const rows = [
      { at: DAY_ONE, used: 40, resetsAt: reset },
      { at: DAY_ONE + HOUR, used: 41, resetsAt: reset },
      { at: DAY_ONE + 2 * HOUR, used: 5, resetsAt: reset + week },
      { at: DAY_ONE + 3 * HOUR, used: 8, resetsAt: reset + week },
    ];
    // 40 to 41 is 1; the first look at the new week says 5 were used since the refresh; then 3 more.
    expect(risesOf(rows).map(rise => rise.points)).toEqual([1, 5, 3]);
  });
  it('a reset time that moves on, with nothing used yet, adds nothing', () => {
    const week = 7 * 24 * HOUR;
    const rows = [
      { at: DAY_ONE, used: 40, resetsAt: DAY_ONE + HOUR },
      { at: DAY_ONE + 2 * HOUR, used: 0, resetsAt: DAY_ONE + HOUR + week },
    ];
    expect(risesOf(rows)).toEqual([]);
  });
  it('readings out of order are read in time order, and a reading that is not a number is ignored', () => {
    const rows = [
      { at: DAY_ONE + 2 * HOUR, used: 15 },
      { at: DAY_ONE, used: 10 },
      { at: DAY_ONE + HOUR, used: Number.NaN },
      { at: DAY_ONE + 3 * HOUR, used: 15 },
    ];
    expect(sum(risesOf(rows))).toBe(5);
  });
});

const burnBars = (logins: Parameters<typeof weightedRises>[0], now: number, zone: string) => {
  const { rises, unknownSize } = weightedRises(logins, now);
  return { ...barsOf(rises, now, zone), unknownSize };
};

describe('weightedRises and barsOf', () => {
  // Now is 8:30 AM Pacific on the invented day: the last hour bar is the 8 o'clock hour, the last day bar is today.
  const now = DAY_ONE + 8 * HOUR + 30 * 60_000;
  const login = (id: string, size: number | undefined, samples: ReturnType<typeof hourly>) => ({
    id,
    ...(size === undefined ? {} : { size }),
    samples,
  });
  /*
   * alpha (Ultra, x1): 10, 12, 14, 14, 17, 2, 2, 3 from midnight. Climbs: +2 at 1, +2 at 2, +3 at 4; the two lows in a row at 5 and 6
   *   are a refresh, then +1 at 7. Points: 2, 2, 3, 1 = 8.
   * beta (Max, x0.5): 50, 50, 40, 56. The lone low at 2 is nothing; at 3 the climb is 6 above the highest (50) = 6 points, 3 weighed.
   * gamma has no readings. delta has readings but no known size: named, adds nothing.
   * Weighed per hour: 1 -> 2, 2 -> 2, 3 -> 3, 4 -> 3, 7 -> 1; the day is 11.
   */
  const logins = [
    login('alpha', 10, hourly(DAY_ONE, 10, [2, 2, 0, 3, -15, 0, 1])),
    login('beta', 5, hourly(DAY_ONE, 50, [0, -10, 16])),
    login('gamma', 1, []),
    login('delta', undefined, hourly(DAY_ONE, 0, [40])),
  ];
  const bars = burnBars(logins, now, ZONE);

  it('weighs points to one Ultra week, per hour, the last bar being the hour of now', () => {
    expect(bars.hours).toHaveLength(24);
    const at = (hour: number) => bars.hours[23 - (8 - hour)];
    expect([at(0), at(1), at(2), at(3), at(4), at(5), at(6), at(7), at(8)]).toEqual([0, 2, 2, 3, 3, 0, 0, 1, 0]);
    expect(bars.hours.reduce((total, value) => total + value, 0)).toBe(11);
  });
  it('and per quarter hour, the last of the 96 being the quarter of now (8:30 to 8:45), a climb in the quarter it was read in', () => {
    expect(bars.quarters).toHaveLength(96);
    // The reading at 1:00 is 7 hours 30 minutes = 30 quarters before 8:30: bar 95 - 30.
    expect(bars.quarters[95 - 30]).toBe(2);
    expect(bars.quarters[95 - 26]).toBe(2);
    expect(bars.quarters.reduce((total, value) => total + value, 0)).toBe(11);
    expect(bars.quarters.filter(value => value > 0)).toHaveLength(5);
  });
  it('and per day, the last bar being today (the viewer’s day)', () => {
    expect(bars.days).toHaveLength(14);
    expect(bars.days[13]).toBe(11);
    expect(bars.days.slice(0, 13).every(value => value === 0)).toBe(true);
  });
  it('a login of unknown size adds nothing and is named', () => {
    expect(bars.unknownSize).toEqual(['delta']);
  });
  it('the climbs of a login of unknown size are kept in a unit of their own: percent of ITS week as read, never weighed, never missing', () => {
    // delta read 0 then 40: one climb of 40 points of its own week, at 1:00. It is named, in `apart`, and not in the weighed climbs.
    const both = weightedRises(logins, now);
    expect(both.unknownSize).toEqual(['delta']);
    expect(both.apart).toEqual([{ at: DAY_ONE + HOUR, points: 40 }]);
    expect(both.sized).toEqual(['alpha', 'beta', 'gamma']);
    expect(sum(both.rises)).toBe(11);
  });
  it('only logins of unknown size: nothing is weighed, nothing is sized, and what they used is all in `apart`', () => {
    const only = weightedRises([login('pro', undefined, hourly(DAY_ONE, 0, [40]))], now);
    expect(only.rises).toEqual([]);
    expect(only.sized).toEqual([]);
    expect(sum(only.apart)).toBe(40);
  });
  it('a climb older than the bars, or in the future, is not in them', () => {
    const old = login('old', 10, [
      { at: now - 20 * 24 * HOUR, used: 10 },
      { at: now - 19 * 24 * HOUR, used: 60 },
    ]);
    const late = login('late', 10, [
      { at: now - 2 * HOUR, used: 1 },
      { at: now + 2 * HOUR, used: 90 },
    ]);
    const out = burnBars([old, late], now, ZONE);
    expect(out.days.every(value => value === 0)).toBe(true);
    expect(out.hours.every(value => value === 0)).toBe(true);
  });
  it('a climb at 11 PM Pacific belongs to that Pacific day, not the UTC one', () => {
    const lateNight = Date.parse('2026-12-10T23:00:00-08:00');
    const out = burnBars(
      [
        login('a', 10, [
          { at: lateNight - HOUR, used: 10 },
          { at: lateNight, used: 30 },
        ]),
      ],
      Date.parse('2026-12-11T12:30:00-08:00'),
      ZONE,
    );
    expect(out.days[12]).toBe(20);
    expect(out.days[13]).toBe(0);
  });
  it('a day of 23 hours (the clocks going forward) is still one bar', () => {
    const before = Date.parse('2027-03-13T12:00:00-08:00');
    const after = Date.parse('2027-03-14T12:00:00-07:00');
    const out = burnBars(
      [
        login('a', 10, [
          { at: before, used: 10 },
          { at: before + HOUR, used: 25 },
          { at: after, used: 30 },
        ]),
      ],
      after + HOUR,
      ZONE,
    );
    expect(out.days[12]).toBe(15);
    expect(out.days[13]).toBe(5);
  });
});

describe('firstRead', () => {
  const now = Date.parse('2026-12-11T12:30:00-08:00');
  it('finds the hour bar and the day bar that hold the first reading, the last bar being now', () => {
    expect(firstRead(now - 2 * HOUR, now, ZONE)).toEqual({ quarter: 87, hour: 21, day: 13 });
    expect(firstRead(now - 3 * 24 * HOUR, now, ZONE)).toEqual({ quarter: 0, hour: 0, day: 10 });
  });
  it('a first reading older than the bars means all of them are read', () => {
    expect(firstRead(now - 20 * 24 * HOUR, now, ZONE)).toEqual({ quarter: 0, hour: 0, day: 0 });
  });
  it('no reading, or one from the future, means none of them are', () => {
    expect(firstRead(undefined, now, ZONE)).toEqual({ quarter: 96, hour: 24, day: 14 });
    expect(firstRead(now + HOUR, now, ZONE)).toEqual({ quarter: 96, hour: 24, day: 14 });
  });
});

describe('fullDaysUsed', () => {
  const days = (finished: number) => [0, 0, 0, 0, 0, 0, ...new Array<number>(7).fill(finished), 999];
  it('adds the last 7 FINISHED days (today so far is left out) and says how many days they are', () => {
    expect(fullDaysUsed(days(20), 5)).toEqual({ count: 7, points: 140 });
    expect(fullDaysUsed(days(20), 0)).toEqual({ count: 7, points: 140 });
  });
  it('with fewer days read it counts the days that were read whole: the first read day is partial, so 6, 1 and then none', () => {
    expect(fullDaysUsed(days(20), 6)).toEqual({ count: 6, points: 120 });
    expect(fullDaysUsed(days(20), 11)).toEqual({ count: 1, points: 20 });
    expect(fullDaysUsed(days(20), 12)).toBeUndefined();
    expect(fullDaysUsed(days(20), 13)).toBeUndefined();
    expect(fullDaysUsed(days(20), 14)).toBeUndefined();
  });
  it('says nothing for bars that are not 14 days', () => {
    expect(fullDaysUsed([], 0)).toBeUndefined();
  });
});

describe('barStarts', () => {
  it("lists the 24 hours and the 14 days oldest first, the last being now's hour and today, in the viewer's zone", () => {
    const now = DAY_ONE + 8.5 * HOUR;
    const { hours, days } = barStarts(now, ZONE);
    expect(hours).toHaveLength(24);
    expect(days).toHaveLength(14);
    expect(hours.at(-1)).toBe(DAY_ONE + 8 * HOUR);
    expect(hours[0]).toBe(DAY_ONE + 8 * HOUR - 23 * HOUR);
    expect(days.at(-1)).toBe(DAY_ONE);
    expect(days[0]).toBe(Date.parse('2026-11-27T00:00:00-08:00'));
  });
  it('starts the day the clocks go back at its own midnight (25 hours long), and the day they go forward at its own', () => {
    const back = barStarts(Date.parse('2026-11-03T12:00:00-08:00'), ZONE).days;
    expect(back.map(at => new Date(at).toISOString())).toContain('2026-11-01T07:00:00.000Z');
    expect(back.at(-1)).toBe(Date.parse('2026-11-03T00:00:00-08:00'));
    expect(new Set(back).size).toBe(14);
    // 2027-03-14 is the day the clocks go forward in Pacific time (23 hours long); it starts at 00:00 PST.
    const forward = barStarts(Date.parse('2027-03-15T12:00:00-07:00'), ZONE).days;
    expect(forward.map(at => new Date(at).toISOString())).toContain('2027-03-14T08:00:00.000Z');
    expect(forward.at(-1)).toBe(Date.parse('2027-03-15T00:00:00-07:00'));
    expect(new Set(forward).size).toBe(14);
  });
});
