/**
 * WHAT ONE RUNTIME TILE SAYS on New ferret, where every runtime of the machine is on the page at once: whether it can be
 * chosen, why not, and the short facts under its name. Pure: the clock and the time words are handed in.
 *
 * NO SECOND RULE. Whether a runtime can start is the daemon's (`available` / `unavailableReason`, the fact a start is judged
 * by); whether its login is spent or signed out is Usage's row (`atLimit`, `authOk`). A limit whose reset time has passed holds
 * nobody back: the reading is simply older than the reset.
 */

import type { AccountPickerOption } from './daemon-picker-model.ts';
import { type QuotaPart, quotaParts } from './quota-text.ts';

/** When the login's limit lifts, in epoch milliseconds; `null` when the reading names no time. */
export const limitLiftsAt = (quota: NonNullable<AccountPickerOption['quota']>): number | null => {
  if (quota.retryAt !== undefined) return quota.retryAt;
  const spent = [
    [quota.fiveHourPercent, quota.fiveHourResetAt],
    [quota.weeklyPercent, quota.weeklyResetAt],
  ].flatMap(([percent, at]) => (percent !== undefined && percent >= 100 && at !== undefined ? [at] : []));
  return spent.length === 0 ? null : Math.max(...spent);
};

/** Why a runtime cannot be chosen now, or `null` when it can. `timeOf` words an instant in the reader's own time zone. */
export const blockedReason = (
  option: AccountPickerOption,
  now: number,
  timeOf: (instant: number) => string,
): string | null => {
  if (!option.available) return option.unavailableReason ?? 'It cannot start.';
  if (option.quota === null) return null;
  if (option.quota.authOk === false) return 'Not signed in.';
  if (option.quota.atLimit !== true) return null;
  const lifts = limitLiftsAt(option.quota);
  if (lifts === null) return 'Out of quota.';
  return lifts <= now ? null : `Out of quota until ${timeOf(lifts)}.`;
};

const isWindow = (part: QuotaPart): boolean => /^(5h|wk) \d+%$/u.test(part.text);

/** The quota facts under a usable runtime's name; the windows say once, after the last, that they are what was USED. */
export const tileFacts = (option: AccountPickerOption, now: number): readonly QuotaPart[] => {
  // A limit that has lifted is not news any more: a tile that can be chosen never says "at limit".
  const parts = quotaParts(option.quota, now).filter(part => part.text !== 'at limit');
  const last = parts.findLastIndex(isWindow);
  return parts.map((part, index) => (index === last ? { ...part, text: `${part.text} used` } : part));
};

/**
 * The order tiles are drawn in: the usable first, else the daemon's own order. `held` is the order already on screen: it is
 * kept as it is (a runtime that runs out while somebody looks greys in place), and a runtime new since then goes last.
 */
export const tileOrder = (
  options: readonly AccountPickerOption[],
  usable: (option: AccountPickerOption) => boolean,
  held: readonly string[],
): readonly string[] => {
  const present = new Set(options.map(option => option.wrapper));
  const kept = held.filter(wrapper => present.has(wrapper));
  const fresh = options.filter(option => !kept.includes(option.wrapper));
  return [
    ...kept,
    ...fresh.filter(usable).map(option => option.wrapper),
    ...fresh.filter(option => !usable(option)).map(option => option.wrapper),
  ];
};
