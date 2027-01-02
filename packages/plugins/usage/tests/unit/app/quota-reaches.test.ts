/** `quotaReaches`: the rule behind a list row's usage chip, which appears only when a window runs high. */
import { describe, expect, it } from 'bun:test';
import { quotaChip, quotaReaches } from '../../../app/shell/quota-readout.tsx';

describe('quotaReaches', () => {
  it('is false for unknown and for low usage in both windows', () => {
    expect(quotaReaches(null, 50)).toBe(false);
    expect(quotaReaches({}, 50)).toBe(false);
    expect(quotaReaches({ fiveHourPercent: 0, weeklyPercent: 0 }, 50)).toBe(false);
    expect(quotaReaches({ fiveHourPercent: 49, weeklyPercent: 12 }, 50)).toBe(false);
  });
  it('is true from the threshold in either window', () => {
    expect(quotaReaches({ fiveHourPercent: 50, weeklyPercent: 0 }, 50)).toBe(true);
    expect(quotaReaches({ fiveHourPercent: 3, weeklyPercent: 71 }, 50)).toBe(true);
  });
  it('is true at the limit or when the login needs signing in, whatever the figures', () => {
    expect(quotaReaches({ atLimit: true }, 50)).toBe(true);
    expect(quotaReaches({ authOk: false }, 50)).toBe(true);
  });
});

describe('a window that refilled since it was read', () => {
  const NOW = Date.parse('2026-12-26T20:00:00.000Z');
  it('is not high, and its limit is over', () => {
    const quota = { fiveHourPercent: 100, fiveHourResetAt: NOW, atLimit: true };
    expect(quotaReaches(quota, 50, NOW - 1)).toBe(true);
    expect(quotaReaches(quota, 50, NOW)).toBe(false);
    expect(quotaChip(quota, 50, NOW)).toBeNull();
    const chip = quotaChip({ ...quota, weeklyPercent: 88 }, 50, NOW);
    expect(chip).toMatchObject({ weeklyPercent: 88, atLimit: false });
    expect(chip?.fiveHourPercent).toBeUndefined();
  });
});

describe('quotaChip', () => {
  it('is null when nothing reaches the threshold', () => {
    expect(quotaChip({ fiveHourPercent: 10, weeklyPercent: 49 }, 50)).toBeNull();
    expect(quotaChip(null, 50)).toBeNull();
  });
  it('names the ONE window that is running out most, so the chip stays tiny and of known width', () => {
    expect(quotaChip({ fiveHourPercent: 72, weeklyPercent: 31 }, 50)).toMatchObject({ fiveHourPercent: 72 });
    expect(quotaChip({ fiveHourPercent: 72, weeklyPercent: 31 }, 50)?.weeklyPercent).toBeUndefined();
    expect(quotaChip({ fiveHourPercent: 2, weeklyPercent: 88 }, 50)?.fiveHourPercent).toBeUndefined();
    expect(quotaChip({ fiveHourPercent: 2, weeklyPercent: 88 }, 50)?.weeklyPercent).toBe(88);
    // both high: the higher one, the 5-hour window on a tie
    expect(quotaChip({ fiveHourPercent: 72, weeklyPercent: 88 }, 50)).toMatchObject({ weeklyPercent: 88 });
    expect(quotaChip({ fiveHourPercent: 90, weeklyPercent: 90 }, 50)).toMatchObject({ fiveHourPercent: 90 });
  });
  it('keeps an at-limit or signed-out account whole', () => {
    expect(quotaChip({ atLimit: true, fiveHourPercent: 100 }, 50)).toMatchObject({ atLimit: true });
    expect(quotaChip({ authOk: false }, 50)).toMatchObject({ authOk: false });
  });
  it('an at-limit or signed-out account whose windows are both under the line keeps its badge and drops the numbers', () => {
    const limited = quotaChip({ atLimit: true, fiveHourPercent: 30, weeklyPercent: 12 }, 50);
    expect(limited).toMatchObject({ atLimit: true });
    expect(limited?.fiveHourPercent).toBeUndefined();
    expect(limited?.weeklyPercent).toBeUndefined();
    const signedOut = quotaChip({ authOk: false, fiveHourPercent: 4, weeklyPercent: 49 }, 50);
    expect(signedOut).toMatchObject({ authOk: false });
    expect(signedOut?.fiveHourPercent).toBeUndefined();
    expect(signedOut?.weeklyPercent).toBeUndefined();
  });
});
