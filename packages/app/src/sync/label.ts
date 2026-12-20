/**
 * The "As of 3:42 PM" a screen shows over a copy it cannot prove is current (the store's `asOf`): the time of day
 * today, the day and time before that. Pure; the caller passes the instants and the zone it shows time in.
 */
export function asOfLabel(asOf: number, now: number, timeZone?: string, locale = 'en-US'): string {
  const zone = timeZone === undefined ? {} : { timeZone };
  const day = (ms: number): string => new Intl.DateTimeFormat('en-CA', { ...zone, dateStyle: 'short' }).format(ms);
  const time = new Intl.DateTimeFormat(locale, { ...zone, hour: 'numeric', minute: '2-digit' }).format(asOf);
  if (day(asOf) === day(now)) return `As of ${time}`;
  const date = new Intl.DateTimeFormat(locale, { ...zone, month: 'short', day: 'numeric' }).format(asOf);
  return `As of ${date}, ${time}`;
}
