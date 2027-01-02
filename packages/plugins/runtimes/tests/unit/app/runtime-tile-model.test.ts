import { describe, expect, it } from 'bun:test';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { type AccountPickerOption, accountPickerOptions } from '../../../app/lib/daemon-picker-model.ts';
import {
  blockedReason as reasonAt,
  cardWords,
  limitLiftsAt,
  needsSetup,
  noneCanStartButton,
  noneCanStartLine,
  noneCanStartWords,
  NOT_READ_YET,
  OLD_READING,
  foldedWords,
  readingIsOld,
  tileOrder,
  usageIsFresh,
} from '../../../app/lib/runtime-tile-model.ts';
import { pickerAccount } from './support/picker.ts';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const HOUR = 3_600_000;
const timeOf = (instant: number): string => `<${new Date(instant).toISOString().slice(11, 16)}>`;
/** A reading collected a minute ago: fresh. */
const FRESH = NOW - 60_000;
/** The same, with a fresh reading unless the test says otherwise. */
const blockedReason = (
  option: AccountPickerOption,
  now: number,
  words: (instant: number) => string,
  usageAt: number | null = FRESH,
): string | null => reasonAt(option, now, words, usageAt);

/** One option, as the picker builds it from the daemon's roster and Usage's row. */
const optionOf = (
  quota: Partial<UsageAccountView> | null,
  account: Partial<Parameters<typeof pickerAccount>[0]> = {},
): AccountPickerOption => {
  const options = accountPickerOptions(
    [pickerAccount({ wrapper: 'claude-a', ...account })],
    quota === null ? [] : [{ agent: `login-${account.wrapper ?? 'claude-a'}`, ...quota }],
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

describe('a usage reading blocks a tile only while it is fresh', () => {
  const limited = optionOf({ atLimit: true, retryAt: NOW + 3 * HOUR });
  const signedOut = optionOf({ authOk: false });

  it('is fresh for 15 minutes (three missed collections of the daemon’s 5-minute refresh), and never when its time is unknown', () => {
    expect(usageIsFresh(NOW - 15 * 60_000, NOW)).toBe(true);
    expect(usageIsFresh(NOW - 15 * 60_000 - 1, NOW)).toBe(false);
    expect(usageIsFresh(null, NOW)).toBe(false);
  });

  it('holds a limit whose end is known until then, and one that names no end for an hour after it was read', () => {
    const read = (ago: number, more: Partial<UsageAccountView>) =>
      optionOf({ readAt: new Date(NOW - ago).toISOString() as never, ...more });
    const full = { atLimit: true, weeklyPercent: 100, weeklyResetAt: NOW + 48 * HOUR };
    expect(blockedReason(read(HOUR, full), NOW, timeOf)).toStartWith('Out of quota until ');
    expect(blockedReason(read(9 * HOUR, full), NOW, timeOf), 'its week runs on').toStartWith('Out of quota until ');
    const endless = { atLimit: true, weeklyPercent: 100 };
    expect(blockedReason(read(HOUR, endless), NOW, timeOf)).toBe('Out of quota.');
    const old = read(9 * HOUR, endless);
    expect(blockedReason(old, NOW, timeOf), 'nobody has looked for 9 hours').toBeNull();
    expect(readingIsOld(old, NOW, timeOf, FRESH)).toBe(true);
    expect(cardWords(old, NOW, true)).toMatchObject({ leftWords: OLD_READING, refill: 'read 9 h ago' });
    expect(blockedReason(read(9 * HOUR, { authOk: false }), NOW, timeOf)).toBe('Not signed in.');
  });

  it('blocks on a fresh limit and a fresh sign-out', () => {
    expect(blockedReason(limited, NOW, timeOf, NOW - 60_000)).toStartWith('Out of quota until ');
    expect(blockedReason(signedOut, NOW, timeOf, NOW - 60_000)).toBe('Not signed in.');
  });

  it('leaves a tile pickable on an old reading, and says the reading is old instead of the figures', () => {
    const old = NOW - 20 * 60_000;
    for (const option of [limited, signedOut]) {
      expect(blockedReason(option, NOW, timeOf, old)).toBeNull();
      expect(readingIsOld(option, NOW, timeOf, old)).toBe(true);
      // What the tile says in place of its figures.
      expect(OLD_READING).toBe('Quota reading is old');
    }
  });

  it('leaves a tile pickable when the read failed, or Usage has no row for it, and says nothing about quota', () => {
    // A failed or stale read has no time: the picker then holds no row either, but even a row with no time blocks nothing.
    expect(blockedReason(limited, NOW, timeOf, null)).toBeNull();
    const missing = optionOf(null);
    expect(blockedReason(missing, NOW, timeOf, FRESH)).toBeNull();
    expect(readingIsOld(missing, NOW, timeOf, null), 'no reading at all: no words').toBe(false);
  });

  it('never says a reading is old when it would not have blocked anything', () => {
    expect(readingIsOld(optionOf({ fiveHourPercent: 10 }), NOW, timeOf, null)).toBe(false);
    expect(readingIsOld(optionOf({ atLimit: true, retryAt: NOW - HOUR }), NOW, timeOf, null), 'a passed reset').toBe(
      false,
    );
  });

  it('leaves a tile pickable once the limit’s own time has passed, with a fresh reading', () => {
    expect(blockedReason(limited, NOW + 3 * HOUR, timeOf, NOW + 3 * HOUR - 1_000)).toBeNull();
  });

  it('blocks on the daemon’s own reason whatever the reading says, old or missing', () => {
    const cannot = optionOf({ atLimit: true }, { available: false, unavailableReason: 'Claude is not installed' });
    expect(blockedReason(cannot, NOW, timeOf, NOW - 20 * 60_000)).toBe('Claude is not installed');
    expect(blockedReason(cannot, NOW, timeOf, null)).toBe('Claude is not installed');
    expect(
      readingIsOld(cannot, NOW, timeOf, null),
      'a tile the daemon blocks says why, not that a reading is old',
    ).toBe(false);
  });

  it('lets the clock alone unblock a tile: the reading ages past 15 minutes, or the reset time passes', () => {
    const at = NOW - 60_000;
    expect(blockedReason(limited, NOW, timeOf, at)).not.toBeNull();
    expect(blockedReason(limited, at + 16 * 60_000, timeOf, at), 'the same reading, 16 minutes on').toBeNull();
    const lifts = NOW + 10 * 60_000;
    const soon = optionOf({ atLimit: true, retryAt: lifts });
    expect(blockedReason(soon, lifts - 1, timeOf, at)).not.toBeNull();
    expect(blockedReason(soon, lifts, timeOf, at)).toBeNull();
  });
});

describe('noneCanStartLine', () => {
  it('names the earliest known time one is back, among the blocked ones', () => {
    const soon = optionOf({ atLimit: true, retryAt: NOW + 2 * HOUR }, { wrapper: 'a' });
    const later = optionOf({ atLimit: true, retryAt: NOW + 9 * HOUR }, { wrapper: 'b' });
    const none = optionOf(null, { wrapper: 'c', available: false, unavailableReason: 'Claude is not installed' });
    expect(noneCanStartLine([later, none, soon], NOW, timeOf)).toBe(
      `No runtime can start now. The first one is back at ${timeOf(NOW + 2 * HOUR)}.`,
    );
  });

  it('says only that none can start when no time is known', () => {
    const none = optionOf(null, { available: false, unavailableReason: 'Claude is not installed' });
    expect(noneCanStartLine([none, optionOf({ authOk: false })], NOW, timeOf)).toBe('No runtime can start now.');
  });
});

describe('noneCanStartWords', () => {
  const signedOut = (wrapper: string) =>
    optionOf({ authOk: false }, { wrapper, available: false, unavailableReason: 'Needs sign-in' });

  it('on the first day (every runtime waits for a person) says what to do, not only that none can start', () => {
    expect(noneCanStartWords([signedOut('a'), signedOut('b')], NOW, timeOf)).toBe(
      'No runtime is ready yet. Sign in to one to start a ferret.',
    );
    expect(needsSetup(signedOut('a'))).toBe(true);
  });

  it('says "Set one up" (and the button "Set up") when any runtime needs more than a sign-in, such as a program that is not installed', () => {
    const missing = optionOf(null, {
      wrapper: 'c',
      available: false,
      unavailableReason: 'Claude is not installed on this machine',
    });
    expect(noneCanStartWords([missing], NOW, timeOf)).toBe('No runtime is ready yet. Set one up to start a ferret.');
    expect(noneCanStartWords([signedOut('a'), missing], NOW, timeOf)).toBe(
      'No runtime is ready yet. Set one up to start a ferret.',
    );
    expect(noneCanStartButton([missing])).toBe('Set up');
    expect(noneCanStartButton([signedOut('a'), signedOut('b')])).toBe('Sign in');
  });

  it('keeps the old line, with the time it is back, when one only waits for its quota', () => {
    const spent = optionOf(
      { atLimit: true, authOk: true, retryAt: NOW + 2 * HOUR },
      { wrapper: 'a', available: false, unavailableReason: 'At its limit' },
    );
    expect(needsSetup(spent)).toBe(false);
    expect(noneCanStartWords([spent, signedOut('b')], NOW, timeOf)).toBe(
      `No runtime can start now. The first one is back at ${timeOf(NOW + 2 * HOUR)}.`,
    );
  });

  it('is the old line for nothing blocked at all (never an empty claim of "sign in")', () => {
    expect(noneCanStartWords([], NOW, timeOf)).toBe('No runtime can start now.');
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

describe('foldedWords', () => {
  const setup = (wrapper: string) => optionOf(null, { wrapper, available: false, unavailableReason: 'Not installed' });
  const spent = (wrapper: string) => optionOf({ atLimit: true, retryAt: NOW + HOUR }, { wrapper });
  const signedOut = (wrapper: string) => optionOf({ authOk: false, atLimit: true }, { wrapper });

  it('counts what needs setup apart from what is out of quota', () => {
    expect(foldedWords([setup('a'), setup('b'), spent('c')])).toBe('2 need setup, 1 out of quota');
    expect(foldedWords([setup('a'), setup('b'), setup('c'), setup('d'), spent('e')])).toBe(
      '4 need setup, 1 out of quota',
    );
  });

  it('says "needs" for one and drops a part that has none', () => {
    expect(foldedWords([setup('a')])).toBe('1 needs setup');
    expect(foldedWords([spent('a'), spent('b')])).toBe('2 out of quota');
    expect(foldedWords([])).toBe('');
  });

  it('counts a signed-out login as setup, even when its reading also says "at limit"', () => {
    expect(foldedWords([signedOut('a')])).toBe('1 needs setup');
  });
});

describe('tileOrder', () => {
  const options = ['a', 'b', 'c', 'd'].map(wrapper => optionOf(null, { wrapper }));
  const usable = (blocked: readonly string[]) => (option: AccountPickerOption) => !blocked.includes(option.wrapper);

  it('puts the runtimes that can be chosen first and keeps the daemon’s order among those with equal left', () => {
    expect(tileOrder(options, usable(['a', 'c']), [], NOW)).toEqual(['b', 'd', 'a', 'c']);
    expect(tileOrder(options, usable([]), [], NOW)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('puts the one with the most left first, the tighter window deciding, and one nobody read after every one that was read', () => {
    const spread = [
      optionOf({ fiveHourPercent: 90 }, { wrapper: 'a' }),
      optionOf(null, { wrapper: 'b' }),
      optionOf({ fiveHourPercent: 10, weeklyPercent: 70 }, { wrapper: 'c' }),
      optionOf({ fiveHourPercent: 0, weeklyPercent: 0 }, { wrapper: 'd' }),
    ];
    // d: 100 left, c: 30 left (the week), a: 10 left, then b: nothing was read.
    expect(tileOrder(spread, () => true, [], NOW)).toEqual(['d', 'c', 'a', 'b']);
  });

  it('judges a window that rolled over since the reading as full again', () => {
    const rolled = optionOf({ fiveHourPercent: 100, fiveHourResetAt: NOW - HOUR }, { wrapper: 'a' });
    const half = optionOf({ fiveHourPercent: 50 }, { wrapper: 'b' });
    expect(tileOrder([half, rolled], () => true, [], NOW)).toEqual(['a', 'b']);
  });

  it('never moves an order already drawn: a runtime that runs out greys in place', () => {
    const first = tileOrder(options, usable([]), [], NOW);
    expect(tileOrder(options, usable(['a']), first, NOW)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('does not re-rank an order already drawn when the figures change', () => {
    const drawn = tileOrder(options, usable([]), [], NOW);
    const changed = [
      optionOf({ fiveHourPercent: 95 }, { wrapper: 'a' }),
      ...['b', 'c', 'd'].map(wrapper => optionOf({ fiveHourPercent: 1 }, { wrapper })),
    ];
    expect(tileOrder(changed, () => true, drawn, NOW)).toEqual(drawn);
  });

  it('puts a runtime that is new since last time last of the usable ones, and drops one that is gone', () => {
    expect(tileOrder(options, usable([]), ['c', 'x', 'a'], NOW)).toEqual(['c', 'a', 'b', 'd']);
    expect(tileOrder(options, usable(['b']), ['c', 'a'], NOW)).toEqual(['c', 'a', 'd', 'b']);
  });
});

describe('cardWords: the three lines of a card', () => {
  const claude = {
    wrapper: 'claude-a',
    displayName: 'Claude A',
    loginName: 'Claude · Studio',
    defaultModel: 'opus[1m]',
  };

  it('says the name, the window that runs out first as one number, the model and the harness, and when it refills', () => {
    const card = cardWords(
      optionOf({ fiveHourPercent: 5, weeklyPercent: 13, weeklyResetAt: NOW + 3 * 24 * HOUR }, claude),
      NOW,
      false,
    );
    expect(card.name).toBe('Claude A');
    expect(card.leftWords).toBe('87% left');
    expect(card.left).toBe(87);
    expect(card.second).toBe('Opus (1M context) · Claude Code · Studio');
    expect(card.refill).toMatch(/^refills /u);
    expect(card.problem).toBeUndefined();
  });

  it('says "Not read yet" with no number, never 100 and never 0, and says the money where a login counts in money', () => {
    const none = cardWords(optionOf(null, claude), NOW, false);
    expect(none.leftWords).toBe(NOT_READ_YET);
    expect(none.left).toBeUndefined();
    expect(none.refill).toBeUndefined();
    const money = cardWords(optionOf({ balance: { amount: 12.4, currency: 'USD' } }, claude), NOW, false);
    expect(money.leftWords).toBe('$12.40 left');
    expect(money.left).toBeUndefined();
  });

  it('says "Refilled" with no number of a login that refilled since it was read, and how old the reading is', () => {
    const card = cardWords(
      optionOf(
        { fiveHourPercent: 100, fiveHourResetAt: NOW - HOUR, readAt: new Date(NOW - 9 * HOUR).toISOString() as never },
        claude,
      ),
      NOW,
      false,
    );
    expect(card.leftWords).toBe('Refilled');
    expect(card.left).toBeUndefined();
    expect(card.refill).toBe('read 9 h ago');
  });

  it('says that a reading is old in the place of its figures', () => {
    const old = cardWords(optionOf({ fiveHourPercent: 40 }, claude), NOW, true);
    expect(old.leftWords).toBe(OLD_READING);
    expect(old.left).toBeUndefined();
  });

  it('leaves the login out where the runtime’s name already has it, and where it is only the harness again', () => {
    expect(cardWords(optionOf(null, { ...claude, displayName: 'Claude Studio' }), NOW, false).second).toBe(
      'Opus (1M context) · Claude Code',
    );
    expect(cardWords(optionOf(null, { ...claude, loginName: 'Claude Code' }), NOW, false).second).toBe(
      'Opus (1M context) · Claude Code',
    );
  });
});
