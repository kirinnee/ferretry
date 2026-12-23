/**
 * WHAT IS LEFT ON A RUNTIME'S LOGIN, in the shape the shared row draws (`LoginUsage`, @ferretry/app/ui), from Usage's own row.
 * Usage says what was USED; a person asks what is LEFT. Unknown is not zero: a window nobody measured is left out, and a login
 * with nothing measured says so in words. Pure: the clock is handed in.
 */

import type { LoginUsageProps } from '@ferretry/app/ui';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { formatQuotaMoney } from './quota-text.ts';

export type LoginLeft = Pick<LoginUsageProps, 'fiveHour' | 'week' | 'money' | 'note'>;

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

const windowLeft = (used: number | undefined, resetAt: number | undefined, now: number): LoginLeft['fiveHour'] => {
  if (used === undefined) return undefined;
  // The window rolled over after this reading was taken: it is full again.
  if (resetAt !== undefined && resetAt <= now) return { left: 100 };
  // A full window has nothing to wait for.
  return { left: 100 - used, ...(resetAt === undefined || used <= 0 ? {} : { resets: fullAgain(resetAt, now) }) };
};

export const loginLeft = (row: UsageAccountView | null, now: number): LoginLeft => {
  const fiveHour = windowLeft(row?.fiveHourPercent, row?.fiveHourResetAt, now);
  const week = windowLeft(row?.weeklyPercent, row?.weeklyResetAt, now);
  const money =
    row?.balance === undefined ? undefined : `${formatQuotaMoney(row.balance.amount, row.balance.currency)} left`;
  const measured = fiveHour !== undefined || week !== undefined || money !== undefined;
  return {
    ...(fiveHour === undefined ? {} : { fiveHour }),
    ...(week === undefined ? {} : { week }),
    ...(money === undefined ? {} : { money }),
    ...(measured
      ? {}
      : {
          note:
            row?.spendUsd === undefined ? 'No usage data' : `${formatQuotaMoney(row.spendUsd, 'USD')} spent this month`,
        }),
  };
};

/** At a quarter left or less a person asks when it is full again; above it they do not. */
const SOON_GONE = 25;

/**
 * The same as ONE number, for a row: the tighter window, with when it is full again only once that matters, or the money. Nothing
 * when nothing was measured: a person can decide nothing with "no usage data".
 */
export const tightestLeft = (row: UsageAccountView | null, now: number): Omit<LoginLeft, 'note'> => {
  const { fiveHour, week, money } = loginLeft(row, now);
  const brief = (window: NonNullable<LoginLeft['week']>) => (window.left <= SOON_GONE ? window : { left: window.left });
  if (fiveHour !== undefined && (week === undefined || fiveHour.left < week.left)) return { fiveHour: brief(fiveHour) };
  if (week !== undefined) return { week: brief(week) };
  return money === undefined ? {} : { money };
};

/**
 * How much a login has left, 0 to 100, for "the one with the most left first". The tighter of its two windows decides. Money and
 * a login nobody measured have no percentage: money that is there goes above a half-used window, not measured just below it,
 * so neither ever hides a login that is known to be fresh, nor sits under one that is nearly spent.
 */
export const leftRank = (row: UsageAccountView | null, now: number): number => {
  const { fiveHour, week } = loginLeft(row, now);
  if (fiveHour !== undefined || week !== undefined) return Math.min(fiveHour?.left ?? 100, week?.left ?? 100);
  if (row?.balance !== undefined) return row.balance.amount > 0 ? 51 : 0;
  return 49;
};
