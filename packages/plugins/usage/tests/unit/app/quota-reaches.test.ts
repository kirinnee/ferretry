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

describe('quotaChip', () => {
  it('is null when nothing reaches the threshold', () => {
    expect(quotaChip({ fiveHourPercent: 10, weeklyPercent: 49 }, 50)).toBeNull();
    expect(quotaChip(null, 50)).toBeNull();
  });
  it('keeps only the windows that reach it, so the chip names what is running out', () => {
    expect(quotaChip({ fiveHourPercent: 72, weeklyPercent: 31 }, 50)).toMatchObject({ fiveHourPercent: 72 });
    expect(quotaChip({ fiveHourPercent: 72, weeklyPercent: 31 }, 50)?.weeklyPercent).toBeUndefined();
    expect(quotaChip({ fiveHourPercent: 2, weeklyPercent: 88 }, 50)?.fiveHourPercent).toBeUndefined();
  });
  it('keeps an at-limit or signed-out account whole', () => {
    expect(quotaChip({ atLimit: true, fiveHourPercent: 100 }, 50)).toMatchObject({ atLimit: true });
    expect(quotaChip({ authOk: false }, 50)).toMatchObject({ authOk: false });
  });
});
