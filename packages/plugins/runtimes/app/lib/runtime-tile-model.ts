/**
 * WHAT ONE RUNTIME TILE SAYS on New ferret, where every runtime of the machine is on the page at once: whether it can be
 * chosen, why not, and the short facts under its name. Pure: the clock and the time words are handed in.
 *
 * NO SECOND RULE. Whether a runtime can start is the daemon's (`available` / `unavailableReason`, the fact a start is judged
 * by, and it ALWAYS blocks); whether its login is spent or signed out is Usage's row (`atLimit`, `authOk`), which may block a
 * tile only while the reading is FRESH. A limit whose reset time has passed holds nobody back: the reading is simply older than
 * the reset (`quotaNow`, Usage's one rule for every surface). HOW OLD: a sign-in and a limit whose end is known are as old as
 * the list they came in, a limit that names no end is as old as the login's own reading (`readAt`). A tile an old reading would have blocked stays pickable and says the reading is old, because the daemon, not this
 * page, is the one that refuses a start.
 */

import { tighterWindow, wholeLeft } from '@ferretry/app/ui';
import { quotaNow } from '@ferretry/plugin-usage/contract';
import { modelWords } from '../../contract/index.ts';
import { accountHealthView } from './account-health-view.ts';
import type { AccountPickerOption } from './daemon-picker-model.ts';
import { leftRank, loginLeft, REFILLED } from './login-left.ts';

/** When the login's limit lifts, in epoch milliseconds; `null` when the reading names no time. */
export const limitLiftsAt = (quota: NonNullable<AccountPickerOption['quota']>): number | null => {
  if (quota.retryAt !== undefined) return quota.retryAt;
  const spent = [
    [quota.fiveHourPercent, quota.fiveHourResetAt],
    [quota.weeklyPercent, quota.weeklyResetAt],
  ].flatMap(([percent, at]) => (percent !== undefined && percent >= 100 && at !== undefined ? [at] : []));
  return spent.length === 0 ? null : Math.max(...spent);
};

/** How old the LIST of readings may be and still block a tile: older than 15 minutes, this page has not heard from the daemon. */
const USAGE_FRESH_MS = 15 * 60_000;

/**
 * How old a login's OWN reading may be and a limit NOBODY KNOWS THE END OF still block a tile: an hour, four missed rounds of the daemon's
 * 15-minute read of every login. A limit whose end is known holds until then, however long ago it was read.
 */
const LIMIT_FRESH_MS = 60 * 60_000;

/** Whether a reading collected at `at` (epoch ms; `null` when unknown, stale, failed or Usage is off) is fresh enough to block. */
export const usageIsFresh = (at: number | null, now: number): boolean => at !== null && now - at <= USAGE_FRESH_MS;

/** Whether the login of this runtime is at a limit that has not ended: the one question every list of logins asks. */
export const limitHolds = (option: AccountPickerOption, now: number): boolean =>
  option.quota !== null && quotaNow(option.quota, now).atLimit;

/**
 * Whether the fact that would block this runtime is fresh: as old as the list for a sign-in and for a limit whose end is known, and as old
 * as the login's own reading for a limit that names no end.
 */
const factIsFresh = (option: AccountPickerOption, now: number, usageAt: number | null): boolean => {
  if (!usageIsFresh(usageAt, now)) return false;
  const { quota } = option;
  if (quota?.readAt === undefined || quota.authOk === false || limitLiftsAt(quota) !== null) return true;
  return !(now - Date.parse(quota.readAt) > LIMIT_FRESH_MS);
};

/** What Usage's row says against a runtime, fresh or not: the reason a reading would block it, or `null`. */
const readingReason = (
  option: AccountPickerOption,
  now: number,
  timeOf: (instant: number) => string,
): string | null => {
  if (option.quota === null) return null;
  if (option.quota.authOk === false) return 'Not signed in.';
  if (!limitHolds(option, now)) return null;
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
  return factIsFresh(option, now, usageAt) ? readingReason(option, now, timeOf) : null;
};

/** Whether a runtime that can be chosen carries an OLD reading that would have blocked it: its line says so instead of the figures. */
export const readingIsOld = (
  option: AccountPickerOption,
  now: number,
  timeOf: (instant: number) => string,
  usageAt: number | null,
): boolean => option.available && !factIsFresh(option, now, usageAt) && readingReason(option, now, timeOf) !== null;

/** The earliest known moment one of these (all blocked) runtimes is back, or `null` when none of them names one. */
const firstBackAt = (blocked: readonly AccountPickerOption[], now: number): number | null => {
  const times = blocked.flatMap(option => {
    const lifts = option.quota !== null && limitHolds(option, now) ? limitLiftsAt(option.quota) : null;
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
  /** A login whose reading is too old to trust ranks after every one that was read and every one nobody read. */
  unread: (option: AccountPickerOption) => boolean = () => false,
): readonly string[] => {
  const rankOf = (option: AccountPickerOption): number =>
    unread(option) ? leftRank(null, now) - 1 : leftRank(option.quota, now);
  const present = new Set(options.map(option => option.wrapper));
  const kept = held.filter(wrapper => present.has(wrapper));
  const fresh = options.filter(option => !kept.includes(option.wrapper));
  return [
    ...kept,
    ...fresh
      .filter(usable)
      .toSorted((left, right) => rankOf(right) - rankOf(left))
      .map(option => option.wrapper),
    ...fresh.filter(option => !usable(option)).map(option => option.wrapper),
  ];
};

/** What a card says in place of its percent when nobody has read what is left on its login. Never 100 and never 0. */
export const NOT_READ_YET = 'Not read yet';
/** The same place for a login whose windows have all refilled since it was read: room, and nobody knows how much is used since. */
export const REFILLED_SINCE = 'Refilled';

/** What one card says, line by line: the same three on every card (the name and what is left; the model and the harness; the bar and when it refills). */
export interface CardWords {
  /** Line one, left: the runtime's name, whole. */
  readonly name: string;
  /** Line one, right: "87% left", "Not read yet", or the words of a reading too old to trust. */
  readonly leftWords: string;
  /** The percent that fills the bar; absent when none stands, and then the bar is empty with a dashed edge. */
  readonly left?: number;
  /** Line two: "Opus 5.6 · Claude Code", and the login only when its name is not in the runtime's name already. */
  readonly second: string;
  /** "read 9 h ago": said of a reading an hour old or more, wherever its figures are. */
  readonly age?: string;
  /** Line three, beside the bar: "refills Sat", with the age of an old reading behind it; a loud word instead when the login needs a person. */
  readonly refill?: string;
  /** The login needs a person ("Needs sign-in"): said loud in place of the refill. "Refresh due" renews itself and is never said. */
  readonly problem?: string;
}

/**
 * The login of a runtime as a card says it: the last part of its name ("Claude · Work" is "Work"), and nothing when that part is only the harness
 * again ("Claude" under "Claude Code"): a card that says one thing three times says nothing.
 */
const loginOf = (option: AccountPickerOption): string | undefined => {
  const name = option.loginName.split(' · ').at(-1)?.trim() ?? '';
  const harness = option.toolName.toLowerCase();
  return name === '' || harness.startsWith(name.toLowerCase()) ? undefined : name;
};

/** The words of one card. `old`: its reading is too old to trust, so it says that in place of its figures. */
export const cardWords = (option: AccountPickerOption, now: number, old: boolean): CardWords => {
  // The one window that runs out first, with when it refills; a login that counts in money says the money, and has no bar to fill.
  const read = old ? undefined : loginLeft(option.quota, now);
  const reading = option.quota === null ? undefined : quotaNow(option.quota, now);
  const age = reading?.old === true && reading.age !== undefined ? `read ${reading.age}` : undefined;
  const window = tighterWindow(read?.fiveHour, read?.week);
  const third = [window?.resets, age].filter(part => part !== undefined).join(' · ');
  const health = option.health === null ? null : accountHealthView(option.health, now, option.credentialStore);
  const needsPerson = health !== null && health.tone !== 'ok' && option.health?.word !== 'refresh_due';
  const model = option.defaultModel === null ? undefined : modelWords(option.defaultModel, option.models);
  const login = loginOf(option);
  const named = login !== undefined && !option.displayName.toLowerCase().includes(login.toLowerCase());
  return {
    name: option.displayName,
    leftWords: old
      ? OLD_READING
      : window !== undefined
        ? `${String(wholeLeft(window.left))}% left`
        : (read?.money ?? (read?.note === REFILLED ? REFILLED_SINCE : NOT_READ_YET)),
    ...(window === undefined ? {} : { left: window.left }),
    second: [model, option.toolName, named ? login : undefined]
      .filter((part): part is string => part !== undefined && part !== '')
      .join(' · '),
    ...(age === undefined ? {} : { age }),
    ...(needsPerson ? { problem: health.label } : third === '' ? {} : { refill: third }),
  };
};
