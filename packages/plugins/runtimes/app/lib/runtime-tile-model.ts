/**
 * WHAT ONE RUNTIME TILE SAYS on New ferret, where every runtime of the machine is on the page at once: whether it can be
 * chosen, why not, and the short facts under its name. Pure: the clock and the time words are handed in.
 *
 * NO SECOND RULE. Whether a runtime can start is the daemon's (`available` / `unavailableReason`, the fact a start is judged
 * by, and it ALWAYS blocks); whether its login is spent or signed out is Usage's row (`atLimit`, `authOk`), which may block a
 * tile only while the reading is FRESH. A limit whose reset time has passed holds nobody back: the reading is simply older than
 * the reset. A tile an old reading would have blocked stays pickable and says the reading is old, because the daemon, not this
 * page, is the one that refuses a start.
 */

import type { AccountPickerOption } from './daemon-picker-model.ts';
import { leftRank } from './login-left.ts';

/** When the login's limit lifts, in epoch milliseconds; `null` when the reading names no time. */
export const limitLiftsAt = (quota: NonNullable<AccountPickerOption['quota']>): number | null => {
  if (quota.retryAt !== undefined) return quota.retryAt;
  const spent = [
    [quota.fiveHourPercent, quota.fiveHourResetAt],
    [quota.weeklyPercent, quota.weeklyResetAt],
  ].flatMap(([percent, at]) => (percent !== undefined && percent >= 100 && at !== undefined ? [at] : []));
  return spent.length === 0 ? null : Math.max(...spent);
};

/**
 * How long a usage reading may be and still block a tile: 15 minutes, which is three missed collections of the daemon's own
 * 5-minute refresh. Older than that it is a guess about a login that may have been signed in or reset since.
 */
const USAGE_FRESH_MS = 15 * 60_000;

/** Whether a reading collected at `at` (epoch ms; `null` when unknown, stale, failed or Usage is off) is fresh enough to block. */
export const usageIsFresh = (at: number | null, now: number): boolean => at !== null && now - at <= USAGE_FRESH_MS;

/** What Usage's row says against a runtime, fresh or not: the reason a reading would block it, or `null`. */
const readingReason = (
  option: AccountPickerOption,
  now: number,
  timeOf: (instant: number) => string,
): string | null => {
  if (option.quota === null) return null;
  if (option.quota.authOk === false) return 'Not signed in.';
  if (option.quota.atLimit !== true) return null;
  const lifts = limitLiftsAt(option.quota);
  if (lifts === null) return 'Out of quota.';
  return lifts <= now ? null : `Out of quota until ${timeOf(lifts)}.`;
};

/**
 * Why a runtime cannot be chosen now, or `null` when it can. `timeOf` words an instant in the reader's own time zone; `usageAt`
 * is when the usage reading was collected.
 */
export const blockedReason = (
  option: AccountPickerOption,
  now: number,
  timeOf: (instant: number) => string,
  usageAt: number | null,
): string | null => {
  if (!option.available) return option.unavailableReason ?? 'It cannot start.';
  return usageIsFresh(usageAt, now) ? readingReason(option, now, timeOf) : null;
};

/** Whether a runtime that can be chosen carries an OLD reading that would have blocked it: its line says so instead of the figures. */
export const readingIsOld = (
  option: AccountPickerOption,
  now: number,
  timeOf: (instant: number) => string,
  usageAt: number | null,
): boolean => option.available && !usageIsFresh(usageAt, now) && readingReason(option, now, timeOf) !== null;

/** The earliest known moment one of these (all blocked) runtimes is back, or `null` when none of them names one. */
const firstBackAt = (blocked: readonly AccountPickerOption[], now: number): number | null => {
  const times = blocked.flatMap(option => {
    const lifts = option.quota?.atLimit === true ? limitLiftsAt(option.quota) : null;
    return lifts !== null && lifts > now ? [lifts] : [];
  });
  return times.length === 0 ? null : Math.min(...times);
};

/** The one line above the tiles when none can be chosen. */
export const noneCanStartLine = (
  blocked: readonly AccountPickerOption[],
  now: number,
  timeOf: (instant: number) => string,
): string => {
  const back = firstBackAt(blocked, now);
  return back === null
    ? 'No runtime can start now.'
    : `No runtime can start now. The first one is back at ${timeOf(back)}.`;
};

/** Whether this blocked runtime waits for a person (a sign-in, an install), not for a quota to come back. */
export const needsSetup = (option: AccountPickerOption): boolean =>
  !option.available && !(option.quota?.atLimit === true && option.quota.authOk !== false);

/** Whether this blocked runtime waits for a person, and only for a sign-in (the daemon's reason says so), not for an install. */
const waitsForSignIn = (option: AccountPickerOption): boolean =>
  needsSetup(option) && /sign/iu.test(option.unavailableReason ?? '');

/**
 * The one sentence above the tiles when none can be chosen. When EVERY blocked runtime waits for a person (the first day), it says
 * what to do, because "No runtime can start now" alone leaves a new person nowhere to go: "Sign in" when each only needs a sign-in,
 * "Set one up" when any needs something else (a program that is not installed): the tile under it says which. Otherwise it is
 * `noneCanStartLine`.
 */
export const noneCanStartWords = (
  blocked: readonly AccountPickerOption[],
  now: number,
  timeOf: (instant: number) => string,
): string => {
  if (blocked.length === 0 || !blocked.every(needsSetup)) return noneCanStartLine(blocked, now, timeOf);
  return blocked.every(waitsForSignIn)
    ? 'No runtime is ready yet. Sign in to one to start a ferret.'
    : 'No runtime is ready yet. Set one up to start a ferret.';
};

/** The label of the one button beside that sentence: it goes to Settings, Runtimes either way. */
export const noneCanStartButton = (blocked: readonly AccountPickerOption[]): string =>
  blocked.every(waitsForSignIn) ? 'Sign in' : 'Set up';

/** What a tile says in place of its figures when the reading behind them is too old to trust. */
export const OLD_READING = 'Quota reading is old';

/** The one line that stands for the runtimes that cannot be chosen: "5 need setup", "4 need setup, 1 out of quota". */
export const foldedWords = (folded: readonly AccountPickerOption[]): string => {
  const spent = folded.filter(option => option.quota?.atLimit === true && option.quota.authOk !== false).length;
  const setup = folded.length - spent;
  return [
    ...(setup === 0 ? [] : [`${String(setup)} ${setup === 1 ? 'needs' : 'need'} setup`]),
    ...(spent === 0 ? [] : [`${String(spent)} out of quota`]),
  ].join(', ');
};

/**
 * The order tiles are drawn in: the usable first, the one with the most left before the others (a tie keeps the daemon's own
 * order), then the rest. `held` is the order already on screen: it is
 * kept as it is (a runtime that runs out while somebody looks greys in place), and a runtime new since then goes last.
 */
export const tileOrder = (
  options: readonly AccountPickerOption[],
  usable: (option: AccountPickerOption) => boolean,
  held: readonly string[],
  now: number,
): readonly string[] => {
  const present = new Set(options.map(option => option.wrapper));
  const kept = held.filter(wrapper => present.has(wrapper));
  const fresh = options.filter(option => !kept.includes(option.wrapper));
  return [
    ...kept,
    ...fresh
      .filter(usable)
      .toSorted((left, right) => leftRank(right.quota, now) - leftRank(left.quota, now))
      .map(option => option.wrapper),
    ...fresh.filter(option => !usable(option)).map(option => option.wrapper),
  ];
};
