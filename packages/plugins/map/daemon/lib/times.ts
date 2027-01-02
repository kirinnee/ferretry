import type { MapTimes } from './words.ts';

/** The zone every page of Ferretry says its times in. */
const ZONE = 'America/Los_Angeles';
const TIME = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'short', day: 'numeric' });
const NAME = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'short' });

/** The times of one map: its zone by its name on that day (`PST`, `PDT`). */
export const timesAt = (at: number): MapTimes => ({
  // Newer engines put a narrow no-break space before AM and PM.
  time: each => TIME.format(each).replaceAll(/\s/gu, ' '),
  day: each => DAY.format(each),
  zone: NAME.formatToParts(at).find(({ type }) => type === 'timeZoneName')?.value ?? 'PT',
});
