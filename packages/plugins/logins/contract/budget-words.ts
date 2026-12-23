import { zonedWords } from '@ferretry/std';

/**
 * How an END of a budget period is worded, once, for everyone who says one (docs/budgets.md "How an end is worded"):
 * the owner's notice, the line a lead is told, the held phrase, a refused start, the pack-start refusal, `fy login ls` and the
 * stopped ferret's page. It sits beside `budgetAmountWords` (the amount, as "at least" when it is a floor).
 */

/**
 * `Wed 4:00 PM PST` — the end of a budget period in ONE zone, with the zone's short name as it is AT that instant, never an ISO
 * time. A WEEKLY end also names its date, `Mon, Dec 28, 12:00 AM PST`: a week is read on the day it began, and a bare "Mon" would
 * look like today (a daily end is always the next midnight, so the weekday is enough). The zone is the caller's: the device's
 * own in the app; in a sentence the daemon writes, the zone the owner's device last reported, else the budget's. It is display
 * only: it never moves where a day or a week begins.
 */
export function budgetResetWords(resetsAtMs: number, zone: string, period: 'daily' | 'weekly' = 'daily'): string {
  return zonedWords(resetsAtMs, zone, period === 'weekly');
}
