/**
 * WHAT IS LEFT ON A RUNTIME'S LOGIN, in the shape the shared row draws (`LoginUsage`, @ferretry/app/ui), from Usage's own row.
 * Usage says what was USED; a person asks what is LEFT. Unknown is not zero: a window nobody measured is left out, and a login
 * with nothing measured says so in words. A window that has refilled since it was read has no number either: it is not "100% left",
 * because nobody has looked. Usage's own rule (`quotaNow`) says which is which. Pure: the clock is handed in.
 */

import type { LoginUsageProps } from '@ferretry/app/ui';
import { type QuotaNow, quotaNow, type UsageAccountView } from '@ferretry/plugin-usage/contract';
import { formatQuotaMoney } from './quota-text.ts';

export type LoginLeft = Pick<LoginUsageProps, 'fiveHour' | 'week' | 'money' | 'note'>;

/** What is said of a login whose every read window has refilled since, in the place of a number. */
export const REFILLED = 'Refilled, not read since';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** When a window is full again: "refills in 40 min", "refills in 1 h 40 min", "refills Sat" (Home says the same). */
export const fullAgain = (at: number, now: number, timeZone?: string): string => {
  const minutes = Math.max(1, Math.round((at - now) / MINUTE));
  if (minutes < 60) return `refills in ${String(minutes)} min`;
  if (at - now < DAY) {
    const rest = minutes % 60;
    return `refills in ${String(Math.floor(minutes / 60))} h${rest === 0 ? '' : ` ${String(rest)} min`}`;
  }
  // A day name alone is only clear inside the coming week.
  const words =
    at - now < 6 * DAY ? { weekday: 'short' as const } : { month: 'short' as const, day: 'numeric' as const };
  return `refills ${new Intl.DateTimeFormat('en-US', { ...words, ...(timeZone === undefined ? {} : { timeZone }) }).format(at)}`;
};

const windowLeft = (
  meaning: QuotaNow['fiveHour'] | undefined,
  used: number | undefined,
  resetAt: number | undefined,
  now: number,
): LoginLeft['fiveHour'] => {
  if (used === undefined || meaning?.kind !== 'live') return undefined;
  // A full window has nothing to wait for.
  return { left: 100 - used, ...(resetAt === undefined || used <= 0 ? {} : { resets: fullAgain(resetAt, now) }) };
};

export const loginLeft = (row: UsageAccountView | null, now: number): LoginLeft => {
  const read = row === null ? undefined : quotaNow(row, now);
  const fiveHour = windowLeft(read?.fiveHour, row?.fiveHourPercent, row?.fiveHourResetAt, now);
  const week = windowLeft(read?.weekly, row?.weeklyPercent, row?.weeklyResetAt, now);
  const refilled = read?.fiveHour.kind === 'refilled' || read?.weekly.kind === 'refilled';
  const money =
    row?.balance === undefined ? undefined : `${formatQuotaMoney(row.balance.amount, row.balance.currency)} left`;
  const measured = fiveHour !== undefined || week !== undefined || money !== undefined;
  return {
    ...(fiveHour === undefined ? {} : { fiveHour }),
    ...(week === undefined ? {} : { week }),
    ...(money === undefined ? {} : { money }),
    // An hour-old number says its age; under that it is as good as now.
    ...(measured
      ? read?.old === true && money === undefined
        ? { note: `Read ${read.age ?? ''}` }
        : {}
      : {
          note: refilled
            ? REFILLED
            : row?.spendUsd === undefined
              ? 'No usage data'
              : `${formatQuotaMoney(row.spendUsd, 'USD')} spent this month`,
        }),
  };
};

/** Under 0, the least a reading can be: a login nobody read. */
const NOT_READ = -1;

/**
 * How much a login has left, 0 to 100, for "the one with the most left first". The tighter of its two windows decides. Money has no
 * percentage: money that is there goes above a half-used window, money that is gone at the bottom of the readings. A login nobody
 * read comes after every one that was read: it is not a guess in the middle of the list. A window that has refilled counts as full for the
 * ORDER alone (its limit is over, which is a fact); the words never say a number for it.
 */
export const leftRank = (row: UsageAccountView | null, now: number): number => {
  const { fiveHour, week, note } = loginLeft(row, now);
  if (fiveHour !== undefined || week !== undefined || note === REFILLED)
    return Math.min(fiveHour?.left ?? 100, week?.left ?? 100);
  if (row?.balance !== undefined) return row.balance.amount > 0 ? 51 : 0;
  return NOT_READ;
};
