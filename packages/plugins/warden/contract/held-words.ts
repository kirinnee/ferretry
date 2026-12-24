/**
 * What a held Warden change SAYS. A loosening of `warden.yaml` waits for the owner's yes, and the owner approves money and
 * authority by reading these sentences: so each is one short plain sentence that is true in every case, with the new value
 * first and "(was …)" behind. First letter capital, NO full stop (the card adds it). WHAT counts as a loosening is
 * `wardenLoosens` in `wire.ts`; only its words live here.
 *
 * Numbers are exact: an amount shows two places only when that is the same number ($0.50, $3.00) and otherwise as
 * written ($0.042); a percent is the written fraction times a hundred; a span is in the unit the owner types.
 */

import type { WardenConfig } from './wire.ts';

type WardenMayActAlone = WardenConfig['mayActAlone'];
type WardenJevActs = WardenConfig['jevActs'];

/** A number as plain digits: no exponent, no trailing zeros. */
const plain = (value: number): string => {
  const text = String(value);
  return text.includes('e') ? value.toFixed(12).replace(/0+$/u, '').replace(/\.$/u, '') : text;
};

/** `$0.50`, `$3.00`, but `$0.042`: two places only when that is the same number. */
export const dollars = (value: number): string => {
  const two = value.toFixed(2);
  return `$${Number(two) === value ? two : plain(value)}`;
};

/** A fraction as the percent the owner types: `0.7` is `70%`, `0.725` is `72.5%`. */
export const percent = (fraction: number): string => `${plain(Number((fraction * 100).toPrecision(12)))}%`;

const counted = (count: number, one: string, many: string): string => `${plain(count)} ${count === 1 ? one : many}`;

/** `1 minute`, `15 minutes`. */
export const minutesWords = (minutes: number): string => counted(minutes, 'minute', 'minutes');

/** `every minute`, `every 2 minutes`. */
export const everyMinutes = (minutes: number): string =>
  minutes === 1 ? 'every minute' : `every ${plain(minutes)} minutes`;

/** `30 seconds` from milliseconds: never a raw millisecond count. */
export const secondsWords = (milliseconds: number): string => counted(milliseconds / 1000, 'second', 'seconds');

/**
 * Names that fit: as many as stay within `budget` characters, then `and N more`. An approval line over 160 characters is
 * not shown above the Allow button, so a long list must shorten itself.
 */
export const listWithin = (items: readonly string[], budget: number): string => {
  const shown: string[] = [];
  let used = 0;
  for (const item of items) {
    if (shown.length > 0 && used + item.length + 2 > budget) break;
    shown.push(item);
    used += item.length + 2;
  }
  const rest = items.length - shown.length;
  return rest === 0 ? listWords(shown) : `${shown.join(', ')} and ${plain(rest)} more`;
};

/** `a`, `a and b`, `a, b and c`. */
export const listWords = (items: readonly string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** Counted nouns for the sentences that say "up to N …". */
export const movesWords = (count: number): string => counted(count, 'move', 'moves');
export const investigationsWords = (count: number): string => counted(count, 'investigation', 'investigations');
export const asksWords = (count: number): string => counted(count, 'yes/no question', 'yes/no questions');

/**
 * Each switch of `mayActAlone`, as the sentence an owner reads when it is turned on. A typed record: a new key does not
 * compile without its words. Every one is only a PERMISSION (it does nothing while the Warden is off).
 */
export const MAY_ACT_ALONE_WORDS: Readonly<Record<keyof WardenMayActAlone, string>> = {
  nudge: 'The Warden may nudge a ferret by itself, and interrupt one that does not answer',
  resume: 'The Warden may resume or revive a ferret by itself',
  restart: 'The Warden may restart a dead or frozen ferret by itself',
  // A failover verdict only ever PROPOSES the move to the owner (auto-move-service.ts), never makes it.
  failover: 'After an investigation the Warden may ask you to move a ferret to another login',
  stop: 'The Warden may stop a ferret by itself',
  closeLeftovers: 'The Warden may close browsers that finished ferrets left running',
  // Worktrees go to a seven-day trash, scratch folders wait their own days: no number here.
  cleanUpWorktrees:
    'The Warden may clean up the worktrees and scratch folders of ferrets that ended long ago, moving them to a trash before they are deleted',
  // The stuck ladder's last step AND the done check (asked "are you done?", no reply in ten minutes).
  kill: 'The Warden may stop, without asking, a ferret that is stuck, or finished and silent when asked',
};

/** What each act of `jevActs` is, for "Jev needs to be N% sure to …". Always true, whether or not the act is allowed alone. */
export const JEV_ACT_WORDS: Readonly<Record<keyof WardenJevActs, string>> = {
  nudge: 'nudge a ferret',
  resume: 'resume a ferret',
  restart: 'restart a ferret',
  stop: 'stop a ferret',
};

/** A confidence bar of `1` means "never". */
export const barWords = (bar: number): string => (bar >= 1 ? 'never' : percent(bar));
