import { describe, expect, it } from 'bun:test';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { fullAgain, leftRank, loginLeft, REFILLED } from '../../../app/lib/login-left.ts';

/** A fixed instant: the clock is always handed in, never read. */
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const row = (fields: Partial<UsageAccountView>): UsageAccountView => ({ agent: 'login-a', ...fields });

describe('fullAgain: when a window is full again', () => {
  it('says minutes under an hour, and never "0 min"', () => {
    expect(fullAgain(NOW + 40 * MINUTE, NOW)).toBe('refills in 40 min');
    expect(fullAgain(NOW + 59 * MINUTE, NOW)).toBe('refills in 59 min');
    expect(fullAgain(NOW + 10_000, NOW)).toBe('refills in 1 min');
    expect(fullAgain(NOW - 5 * MINUTE, NOW), 'a time that has passed is the soonest there is').toBe('refills in 1 min');
  });

  it('says hours, with the minutes left over only when there are some, inside the day', () => {
    expect(fullAgain(NOW + 100 * MINUTE, NOW)).toBe('refills in 1 h 40 min');
    expect(fullAgain(NOW + 2 * HOUR, NOW)).toBe('refills in 2 h');
    expect(fullAgain(NOW + 23 * HOUR + 59 * MINUTE, NOW)).toBe('refills in 23 h 59 min');
  });

  it('says the weekday inside the coming week, and the date after it, in the zone it is given', () => {
    // 2026-12-22 is a Tuesday; three days on it is a Friday, and 8 days on is 30 Dec.
    expect(fullAgain(NOW + 3 * DAY, NOW, 'UTC')).toBe('refills Fri');
    expect(fullAgain(NOW + 8 * DAY, NOW, 'UTC')).toBe('refills Dec 30');
    // The same instant is the next day in a zone that is ahead of it.
    expect(fullAgain(Date.parse('2026-12-25T23:30:00.000Z'), NOW, 'Asia/Singapore')).toBe('refills Sat');
  });

  it('uses the reader’s own zone when none is given', () => {
    expect(fullAgain(NOW + 3 * DAY, NOW)).toMatch(/^refills (Thu|Fri|Sat)$/u);
  });
});

describe('loginLeft: what is left on a login', () => {
  it('turns what was used into what is left, with when it is full again', () => {
    const left = loginLeft(
      row({
        fiveHourPercent: 38,
        fiveHourResetAt: NOW + 100 * MINUTE,
        weeklyPercent: 83,
        weeklyResetAt: NOW + 3 * DAY,
      }),
      NOW,
    );
    expect(left.fiveHour).toEqual({ left: 62, resets: 'refills in 1 h 40 min' });
    expect(left.week?.left).toBe(17);
    expect(left.week?.resets).toStartWith('refills ');
    expect(left.note).toBeUndefined();
    expect(left.money).toBeUndefined();
  });

  it('leaves a window nobody measured out: unknown is not zero', () => {
    expect(loginLeft(row({ weeklyPercent: 20 }), NOW)).toEqual({ week: { left: 80 } });
    expect(loginLeft(row({ fiveHourPercent: 0 }), NOW)).toEqual({ fiveHour: { left: 100 } });
  });

  it('names no time for a window that is untouched, or has no reset time', () => {
    expect(loginLeft(row({ fiveHourPercent: 0, fiveHourResetAt: NOW + HOUR }), NOW).fiveHour).toEqual({ left: 100 });
    expect(loginLeft(row({ fiveHourPercent: 50 }), NOW).fiveHour).toEqual({ left: 50 });
  });

  it('never says "100% left" of a window that refilled since it was read: nobody has looked', () => {
    for (const fiveHourResetAt of [NOW - HOUR, NOW])
      expect(loginLeft(row({ fiveHourPercent: 100, fiveHourResetAt }), NOW)).toEqual({ note: REFILLED });
    // The window that still runs keeps its number.
    expect(loginLeft(row({ fiveHourPercent: 100, fiveHourResetAt: NOW - HOUR, weeklyPercent: 20 }), NOW)).toEqual({
      week: { left: 80 },
    });
  });

  it('says the age of a number an hour old or more, and nothing of a younger one', () => {
    const read = (ago: number) =>
      loginLeft(
        row({ weeklyPercent: 20, weeklyResetAt: NOW + 3 * DAY, readAt: new Date(NOW - ago).toISOString() as never }),
        NOW,
      ).note;
    expect(read(HOUR - 1)).toBeUndefined();
    expect(read(9 * HOUR)).toBe('Read 9 h ago');
  });

  it('says money where a login counts in money', () => {
    expect(loginLeft(row({ balance: { amount: 12.4, currency: 'USD' } }), NOW)).toEqual({ money: '$12.40 left' });
  });

  it('says when nothing was measured, in words, and what was spent when that is all it knows', () => {
    expect(loginLeft(null, NOW)).toEqual({ note: 'No usage data' });
    expect(loginLeft(row({}), NOW)).toEqual({ note: 'No usage data' });
    expect(loginLeft(row({ spendUsd: 12.5 }), NOW)).toEqual({ note: '$12.50 spent this month' });
    expect(loginLeft(row({ spendUsd: 0 }), NOW)).toEqual({ note: '$0.00 spent this month' });
  });

  it('adds no "no usage data" to a login that has something measured', () => {
    expect(loginLeft(row({ weeklyPercent: 1, spendUsd: 3 }), NOW).note).toBeUndefined();
    expect(loginLeft(row({ balance: { amount: 1, currency: 'USD' }, spendUsd: 3 }), NOW).note).toBeUndefined();
  });
});

describe('leftRank: the one with the most left comes first', () => {
  it('is the tighter of the two windows', () => {
    expect(leftRank(row({ fiveHourPercent: 10, weeklyPercent: 70 }), NOW)).toBe(30);
    expect(leftRank(row({ fiveHourPercent: 90, weeklyPercent: 5 }), NOW)).toBe(10);
    expect(leftRank(row({ fiveHourPercent: 40 }), NOW), 'a window nobody measured is not a limit').toBe(60);
    expect(leftRank(row({ weeklyPercent: 25 }), NOW)).toBe(75);
  });

  it('counts a window that rolled over as full', () => {
    expect(leftRank(row({ fiveHourPercent: 100, fiveHourResetAt: NOW - HOUR }), NOW)).toBe(100);
    expect(
      leftRank(row({ fiveHourPercent: 100, fiveHourResetAt: NOW - HOUR, weeklyPercent: 70 }), NOW),
      'and the other window still decides',
    ).toBe(30);
  });

  it('puts money that is there above a half-used window, and money that is gone last', () => {
    expect(leftRank(row({ balance: { amount: 5, currency: 'USD' } }), NOW)).toBe(51);
    expect(leftRank(row({ balance: { amount: 0, currency: 'USD' } }), NOW)).toBe(0);
  });

  it('puts a login nobody read after every one that was read, money that is gone and a spent window included', () => {
    expect(leftRank(null, NOW)).toBeLessThan(0);
    expect(leftRank(row({}), NOW)).toBeLessThan(0);
    expect(leftRank(null, NOW)).toBeLessThan(leftRank(row({ fiveHourPercent: 100 }), NOW));
    expect(leftRank(null, NOW)).toBeLessThan(leftRank(row({ balance: { amount: 0, currency: 'USD' } }), NOW));
  });
});
