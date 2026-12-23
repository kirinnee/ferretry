/**
 * How an END of a budget period is worded, once, for everyone who says one (docs/budgets.md "How an end is worded"):
 * the owner's notice, the line a lead is told, the held phrase, a refused start, the pack-start refusal, `fy login ls` and the
 * stopped ferret's page. It sits beside `budgetAmountWords` (the amount, as "at least" when it is a floor).
 */

/**
 * `Wed 4:00 PM PST` — the end of a budget period in ONE zone, with the zone's short name as it is AT that instant (daylight
 * saving moves it), never an ISO time. The zone is the caller's: the device's own in the app; in a sentence the daemon writes,
 * the zone the owner's device last reported, else the budget's. It is display only: it never moves where a day or a week begins.
 */
export function budgetResetWords(resetsAtMs: number, zone: string): string {
  return (
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    })
      .format(resetsAtMs)
      // Newer engines put a narrow no-break space before AM/PM: one plain space, so the words read and compare the same everywhere.
      .replace(/[\u202f\u00a0]/gu, ' ')
      .replace(',', '')
  );
}
