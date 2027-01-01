import { describe, expect, it } from 'bun:test';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { type AccountPickerOption, accountPickerOptions } from '../../../app/lib/daemon-picker-model.ts';
import {
  bestOtherLogin,
  emptyBoxLine,
  leftLine,
  moveListOrder,
  moveRowHint,
  NO_OTHER_READY,
} from '../../../app/lib/move-choices.ts';
import { pickerAccount, pickerHealth } from './support/picker.ts';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const HOUR = 3_600_000;

interface Seed {
  readonly wrapper: string;
  readonly quota?: Partial<UsageAccountView>;
  readonly word?: 'ready' | 'needs_sign_in' | 'refresh_due';
  readonly available?: boolean;
  readonly model?: string;
}
/** The options as the picker builds them from the roster, Usage's rows and the logins' health. */
const optionsOf = (...seeds: readonly Seed[]): readonly AccountPickerOption[] =>
  accountPickerOptions(
    seeds.map(seed =>
      pickerAccount({
        wrapper: seed.wrapper,
        displayName: seed.wrapper,
        defaultModel: seed.model ?? 'opus-5-6',
        models: [{ id: seed.model ?? 'opus-5-6', label: 'Opus 5.6', available: true }],
        available: seed.available ?? true,
        unavailableReason: seed.available === false ? 'It cannot start.' : null,
      }),
    ),
    seeds.flatMap(seed => (seed.quota === undefined ? [] : [{ agent: `login-${seed.wrapper}`, ...seed.quota }])),
    new Map(seeds.map(seed => [`login-${seed.wrapper}`, pickerHealth(`login-${seed.wrapper}`, seed.word ?? 'ready')])),
  ) ?? [];

const used = (percent: number): Partial<UsageAccountView> => ({
  fiveHourPercent: percent,
  fiveHourResetAt: NOW + 3 * HOUR,
});

describe('the login chosen for a person on the Move page', () => {
  it('is the ready login with the most room, never the one the ferret is on', () => {
    const options = optionsOf(
      { wrapper: 'on', quota: used(5) },
      { wrapper: 'half', quota: used(50) },
      { wrapper: 'roomy', quota: used(10) },
    );
    expect(bestOtherLogin(options, 'on', NOW)?.wrapper).toBe('roomy');
  });

  it('never chooses a login with no number, one that needs a sign-in, one that cannot start or one that is spent', () => {
    const options = optionsOf(
      { wrapper: 'on', quota: used(5) },
      { wrapper: 'unread' },
      { wrapper: 'signin', quota: used(1), word: 'needs_sign_in' },
      { wrapper: 'cannot', quota: used(1), available: false },
      { wrapper: 'spent', quota: { atLimit: true, fiveHourPercent: 100, fiveHourResetAt: NOW + HOUR } },
    );
    expect(bestOtherLogin(options, 'on', NOW)).toBeUndefined();
  });

  it('can choose a resting login that was full and has refilled, though its key has run out, and says how old its reading is', () => {
    const rested = {
      wrapper: 'rested',
      word: 'refresh_due' as const,
      quota: {
        atLimit: true,
        fiveHourPercent: 100,
        fiveHourResetAt: NOW - 4 * HOUR,
        weeklyPercent: 30,
        weeklyResetAt: NOW + 48 * HOUR,
        readAt: new Date(NOW - 9 * HOUR).toISOString() as never,
      },
    };
    const options = optionsOf({ wrapper: 'on', quota: used(5) }, rested);
    expect(bestOtherLogin(options, 'on', NOW)?.wrapper).toBe('rested');
    expect(emptyBoxLine(options, 'on', NOW)).not.toBe(NO_OTHER_READY);
    const row = options.find(option => option.wrapper === 'rested') as AccountPickerOption;
    expect(moveRowHint(row, 'on', NOW)).toBe('Opus 5.6 · 70% left · read 9 h ago');
    expect(leftLine(row, NOW)).toMatch(/^70% left · refills .+ · read 9 h ago$/u);
    // The week is full and runs on: still spent, whatever the five hours did.
    const spent = optionsOf({ ...rested, quota: { ...rested.quota, weeklyPercent: 100 } });
    expect(bestOtherLogin(spent, 'on', NOW)).toBeUndefined();
    expect(emptyBoxLine(spent, 'on', NOW)).toBe(NO_OTHER_READY);
  });

  it('prefers a login that renews itself to nothing at all, and skips an unread one for a read one with little left', () => {
    const options = optionsOf(
      { wrapper: 'on', quota: used(5) },
      { wrapper: 'unread' },
      { wrapper: 'renews', quota: used(60), word: 'refresh_due' },
    );
    expect(bestOtherLogin(options, 'on', NOW)?.wrapper).toBe('renews');
  });

  it('says in one line that none is ready', () => {
    expect(NO_OTHER_READY).toBe('No other login is ready to take it.');
  });
});

describe('the list of the Move page', () => {
  it('has the ready login with the most room on top, one that needs a sign-in and one that cannot start after, and the ferret’s own last', () => {
    const options = optionsOf(
      { wrapper: 'on', quota: used(1) },
      { wrapper: 'low', quota: used(90) },
      { wrapper: 'cannot', quota: used(1), available: false },
      { wrapper: 'signin', quota: used(1), word: 'needs_sign_in' },
      { wrapper: 'roomy', quota: used(10) },
    );
    expect(moveListOrder(options, 'on', NOW).map(option => option.wrapper)).toEqual([
      'roomy',
      'low',
      'signin',
      'cannot',
      'on',
    ]);
  });

  it('gives each row ONE second line: the model and what is left, "needs sign-in" only where it does, and "now" for the own login', () => {
    const options = optionsOf(
      { wrapper: 'on', quota: used(13) },
      { wrapper: 'again', quota: used(20), word: 'needs_sign_in' },
      { wrapper: 'unread' },
    );
    const hint = (wrapper: string) => {
      const option = options.find(candidate => candidate.wrapper === wrapper);
      if (option === undefined) throw new Error(wrapper);
      return moveRowHint(option, 'on', NOW);
    };
    expect(hint('on')).toBe('now · Opus 5.6 · 87% left');
    expect(hint('again')).toBe('Opus 5.6 · 80% left · needs sign-in');
    expect(hint('unread')).toBe('Opus 5.6 · Not read yet');
    for (const wrapper of ['on', 'again', 'unread'])
      expect(hint(wrapper)).not.toMatch(/sign-in on this machine|\b5h\b/u);
  });

  it('says what is left of the chosen login in the card’s words: one number and when it refills', () => {
    const option = optionsOf({ wrapper: 'a', quota: used(13) })[0];
    if (option === undefined) throw new Error('no option');
    expect(leftLine(option, NOW)).toBe('87% left · refills in 3 h');
  });
});
