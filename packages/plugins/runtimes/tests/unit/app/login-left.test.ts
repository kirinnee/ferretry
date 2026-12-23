import { describe, expect, it } from 'bun:test';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { fullAgain, leftRank, loginLeft, tightestLeft } from '../../../app/lib/login-left.ts';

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

  it('reads a window whose reset has passed since the reading as full again', () => {
    expect(loginLeft(row({ fiveHourPercent: 100, fiveHourResetAt: NOW - HOUR }), NOW).fiveHour).toEqual({ left: 100 });
    expect(
      loginLeft(row({ fiveHourPercent: 100, fiveHourResetAt: NOW }), NOW).fiveHour,
      'the very instant it resets',
    ).toEqual({ left: 100 });
  });

  it('says money where a login counts in money', () => {
    expect(loginLeft(row({ balance: { amount: 102.82, currency: 'USD' } }), NOW)).toEqual({ money: '$102.82 left' });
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
  });

  it('puts money that is there above a half-used window, and money that is gone last', () => {
    expect(leftRank(row({ balance: { amount: 5, currency: 'USD' } }), NOW)).toBe(51);
    expect(leftRank(row({ balance: { amount: 0, currency: 'USD' } }), NOW)).toBe(0);
  });

  it('puts a login nobody measured just under a half-used window, never above a fresh one', () => {
    expect(leftRank(null, NOW)).toBe(49);
    expect(leftRank(row({}), NOW)).toBe(49);
    expect(leftRank(null, NOW)).toBeLessThan(leftRank(row({ fiveHourPercent: 0 }), NOW));
    expect(leftRank(null, NOW)).toBeGreaterThan(leftRank(row({ fiveHourPercent: 80 }), NOW));
  });
});

describe('tightestLeft: what is left as ONE number', () => {
  it('is the tighter window, and the week when the two are level', () => {
    expect(tightestLeft(row({ fiveHourPercent: 10, weeklyPercent: 70 }), NOW)).toEqual({ week: { left: 30 } });
    expect(tightestLeft(row({ fiveHourPercent: 40, weeklyPercent: 10 }), NOW)).toEqual({ fiveHour: { left: 60 } });
    expect(tightestLeft(row({ fiveHourPercent: 20, weeklyPercent: 20 }), NOW)).toEqual({ week: { left: 80 } });
    expect(tightestLeft(row({ fiveHourPercent: 20 }), NOW), 'one window measured is the one said').toEqual({
      fiveHour: { left: 80 },
    });
  });

  it('says when it is full again only once a quarter or less is left', () => {
    const resets = NOW + 2 * HOUR;
    expect(tightestLeft(row({ fiveHourPercent: 75, fiveHourResetAt: resets }), NOW)).toEqual({
      fiveHour: { left: 25, resets: 'refills in 2 h' },
    });
    expect(tightestLeft(row({ fiveHourPercent: 74, fiveHourResetAt: resets }), NOW)).toEqual({
      fiveHour: { left: 26 },
    });
    expect(tightestLeft(row({ weeklyPercent: 95, weeklyResetAt: NOW + 3 * DAY }), NOW).week?.resets).toMatch(
      /^refills /u,
    );
  });

  it('falls back to the money, and says nothing when nothing was measured', () => {
    expect(tightestLeft(row({ balance: { amount: 5, currency: 'USD' } }), NOW)).toEqual({ money: '$5.00 left' });
    expect(tightestLeft(row({ spendUsd: 3 }), NOW), 'no "no usage data" on a row').toEqual({});
    expect(tightestLeft(null, NOW)).toEqual({});
  });
});
