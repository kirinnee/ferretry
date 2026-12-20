/** `quotaReaches`: the rule behind a list row's usage chip, which appears only when a window runs high. */
import { describe, expect, it } from 'bun:test';
import { quotaReaches } from '../../../app/shell/quota-readout.tsx';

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
