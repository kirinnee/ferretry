/**
 * `Wed 4:00 PM PST` — an instant worded in ONE zone, with the zone's short name as it is AT that instant (daylight saving moves
 * it; a zone with no abbreviation reads `GMT+8`), never an ISO time. `withDate` adds the month and day, `Mon, Dec 28, 12:00 AM PST`,
 * for an instant that may be days away (a bare "Mon" would look like today). Display only: it decides nothing about when anything
 * begins or ends (docs/standards/datetime).
 */
export function zonedWords(atMs: number, zone: string, withDate = false): string {
  const words = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    ...(withDate ? { month: 'short', day: 'numeric' } : {}),
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
    .format(atMs)
    // Newer engines put a narrow no-break space before AM/PM: one plain space, so the words read and compare the same everywhere.
    .replace(/[\u202f\u00a0]/gu, ' ');
  // The short form has no comma after the weekday; the dated one keeps its commas.
  return withDate ? words : words.replace(',', '');
}
