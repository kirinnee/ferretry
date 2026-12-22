import { describe, expect, it } from 'bun:test';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { type AccountPickerOption, accountPickerOptions } from '../../../app/lib/daemon-picker-model.ts';
import { blockedReason, limitLiftsAt, tileFacts, tileOrder } from '../../../app/lib/runtime-tile-model.ts';
import { pickerAccount } from './support/picker.ts';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const HOUR = 3_600_000;
const timeOf = (instant: number): string => `<${new Date(instant).toISOString().slice(11, 16)}>`;

/** One option, as the picker builds it from the daemon's roster and Usage's row. */
const optionOf = (
  quota: Partial<UsageAccountView> | null,
  account: Partial<Parameters<typeof pickerAccount>[0]> = {},
): AccountPickerOption => {
  const options = accountPickerOptions(
    [pickerAccount({ wrapper: 'claude-a', ...account })],
    quota === null ? [] : [{ agent: 'claude-a', ...quota }],
    null,
  );
  const [option] = options ?? [];
  if (option === undefined) throw new Error('no option');
  return option;
};

describe('blockedReason', () => {
  it('is nothing for a runtime that can start with no quota reading, or a reading with no trouble', () => {
    expect(blockedReason(optionOf(null), NOW, timeOf)).toBeNull();
    expect(blockedReason(optionOf({ fiveHourPercent: 40 }), NOW, timeOf)).toBeNull();
    // 100% alone is a number, not a verdict: Usage says "at limit" or it does not.
    expect(blockedReason(optionOf({ fiveHourPercent: 100, fiveHourResetAt: NOW + HOUR }), NOW, timeOf)).toBeNull();
  });

  it('says the daemon’s own reason for a runtime that cannot start, before anything Usage knows', () => {
    const cannot = optionOf(
      { authOk: false, atLimit: true },
      { available: false, unavailableReason: 'Codex is not installed' },
    );
    expect(blockedReason(cannot, NOW, timeOf)).toBe('Codex is not installed');
    expect(blockedReason(optionOf(null, { available: false, unavailableReason: null }), NOW, timeOf)).toBe(
      'It cannot start.',
    );
  });

  it('says a signed-out login is not signed in', () => {
    expect(blockedReason(optionOf({ authOk: false }), NOW, timeOf)).toBe('Not signed in.');
  });

  it('says out of quota with the time it lifts, in the reader’s words', () => {
    const until = NOW + 3 * HOUR;
    const reason = blockedReason(optionOf({ atLimit: true, retryAt: until }), NOW, timeOf);
    expect(reason).toBe(`Out of quota until ${timeOf(until)}.`);
  });

  it('says out of quota with no time when the reading names none', () => {
    expect(blockedReason(optionOf({ atLimit: true }), NOW, timeOf)).toBe('Out of quota.');
  });

  it('holds nobody back for a limit whose time has passed: the reading is older than the reset', () => {
    expect(blockedReason(optionOf({ atLimit: true, retryAt: NOW - HOUR }), NOW, timeOf)).toBeNull();
    expect(
      blockedReason(optionOf({ atLimit: true, retryAt: NOW }), NOW, timeOf),
      'the very instant it lifts',
    ).toBeNull();
  });
});

describe('limitLiftsAt', () => {
  const quota = (row: Partial<UsageAccountView>) => {
    const found = optionOf(row).quota;
    if (found === null) throw new Error('no quota');
    return found;
  };

  it('takes the daemon’s retry time first, even when a window resets later', () => {
    const row = quota({ atLimit: true, retryAt: NOW + HOUR, fiveHourPercent: 100, fiveHourResetAt: NOW + 9 * HOUR });
    expect(limitLiftsAt(row)).toBe(NOW + HOUR);
  });

  it('otherwise the later of the windows that are SPENT, ignoring one that is not', () => {
    const both = quota({
      fiveHourPercent: 100,
      fiveHourResetAt: NOW + 2 * HOUR,
      weeklyPercent: 100,
      weeklyResetAt: NOW + 50 * HOUR,
    });
    expect(limitLiftsAt(both)).toBe(NOW + 50 * HOUR);
    const one = quota({
      fiveHourPercent: 100,
      fiveHourResetAt: NOW + 2 * HOUR,
      weeklyPercent: 40,
      weeklyResetAt: NOW + 50 * HOUR,
    });
    expect(limitLiftsAt(one), 'a window that is not spent does not hold the login').toBe(NOW + 2 * HOUR);
  });

  it('is nothing when no time is named', () => {
    expect(limitLiftsAt(quota({ atLimit: true }))).toBeNull();
    expect(limitLiftsAt(quota({ fiveHourPercent: 100 })), 'spent but no reset time').toBeNull();
    expect(limitLiftsAt(quota({ fiveHourPercent: 60, fiveHourResetAt: NOW + HOUR }))).toBeNull();
  });
});

describe('tileFacts', () => {
  const words = (row: Partial<UsageAccountView> | null): string[] =>
    tileFacts(optionOf(row), NOW).map(part => part.text);

  it('says "used" once, after the last window', () => {
    expect(words({ fiveHourPercent: 10, weeklyPercent: 20 })).toEqual(['5h 10%', 'wk 20% used']);
    expect(words({ weeklyPercent: 20 })).toEqual(['wk 20% used']);
  });

  it('says nothing for a runtime with no reading, and no "used" without a window', () => {
    expect(words(null)).toEqual([]);
    expect(words({ balance: { amount: 5, currency: 'USD' } })).toEqual(['$5.00 left']);
  });

  it('never says "at limit" on a tile that can be chosen: a limit that has lifted is not news', () => {
    expect(words({ atLimit: true, retryAt: NOW - HOUR, fiveHourPercent: 100 })).toEqual(['5h 100% used']);
  });
});

describe('tileOrder', () => {
  const options = ['a', 'b', 'c', 'd'].map(wrapper => optionOf(null, { wrapper }));
  const usable = (blocked: readonly string[]) => (option: AccountPickerOption) => !blocked.includes(option.wrapper);

  it('puts the runtimes that can be chosen first and keeps the daemon’s order otherwise', () => {
    expect(tileOrder(options, usable(['a', 'c']), [])).toEqual(['b', 'd', 'a', 'c']);
    expect(tileOrder(options, usable([]), [])).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never moves an order already drawn: a runtime that runs out greys in place', () => {
    const first = tileOrder(options, usable([]), []);
    expect(tileOrder(options, usable(['a']), first)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('puts a runtime that is new since last time last, and drops one that is gone', () => {
    expect(tileOrder(options, usable([]), ['c', 'x', 'a'])).toEqual(['c', 'a', 'b', 'd']);
    expect(tileOrder(options, usable(['b']), ['c', 'a'])).toEqual(['c', 'a', 'd', 'b']);
  });
});
