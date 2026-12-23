/**
 * THE TIMES A DECK'S "LATER" CAN TAKE, as one pure function each over the device's own clock and zone (a Date's local parts, so a
 * clock change is the platform's own). Nothing here reads the clock: the caller passes `now`.
 */

/** The hour a "tomorrow" item comes back (docs/agenda.md: tomorrow 9:00 in the device's own time zone). */
export const TOMORROW_HOUR = 9;

/** Tomorrow at 9:00 on the device's own calendar: the next calendar day, never today, however late it is. */
export const tomorrowNine = (now: Date): Date =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, TOMORROW_HOUR, 0, 0, 0);

const HOUR_MS = 3_600_000;

/** One hour and four hours from now, by the clock on the wall (an hour is an hour, whatever the zone does at midnight). */
export const inHours = (now: Date, hours: number): Date => new Date(now.getTime() + hours * HOUR_MS);

export interface LaterChoice {
  readonly key: 'hour' | 'four-hours' | 'tomorrow';
  readonly label: string;
  readonly at: (now: Date) => Date;
}

/** What "Change" offers besides the owner's own time. */
export const LATER_CHOICES: readonly LaterChoice[] = [
  { key: 'hour', label: '1 hour', at: now => inHours(now, 1) },
  { key: 'four-hours', label: '4 hours', at: now => inHours(now, 4) },
  { key: 'tomorrow', label: 'Tomorrow 9 AM', at: tomorrowNine },
];

/** The device's own date and time field (`YYYY-MM-DDTHH:mm`) as an instant, or `undefined` when it is not a time or is not ahead. */
export const ownTime = (field: string, now: Date): Date | undefined => {
  const found = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/u.exec(field);
  if (found === null) return undefined;
  const [, year, month, day, hour, minute] = found.map(Number) as [number, number, number, number, number, number];
  const at = new Date(year, month - 1, day, hour, minute, 0, 0);
  // A date that rolled over (the 31st of April) is no date.
  if (at.getMonth() !== month - 1 || at.getDate() !== day) return undefined;
  return at.getTime() > now.getTime() ? at : undefined;
};

/** "9:00 AM tomorrow", "9:00 AM Thu", or "9:00 AM 3 Jan": how the bar says when an item comes back, on the device's own clock. */
export const backAt = (at: Date, now: Date): string => {
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const days = Math.round(
    (new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      86_400_000,
  );
  if (days <= 0) return `${time} today`;
  if (days === 1) return `${time} tomorrow`;
  return `${time} ${at.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}`;
};
