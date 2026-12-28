/** Instant parsing shared by the warden's pure modules. */
import { zonedWords } from '@ferretry/std';

/** Epoch milliseconds for an ISO instant, or `undefined` when absent or unparseable. */
export function instantMs(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * A reset time as it goes into a KEY (never into words): to the nearest minute. A provider's stamp moves by a second or less between two reads
 * of the same window (and two sources write it, one with fractions, one in whole seconds), so a key with the raw time is a new key at each read:
 * a new line to the lead and a new ask for numbers every time. Empty when there is none.
 */
export function resetKey(value: string | number | undefined): string {
  const ms = typeof value === 'number' ? value : instantMs(value);
  return ms === undefined || !Number.isFinite(ms) ? '' : new Date(Math.round(ms / 60_000) * 60_000).toISOString();
}

/** The latest of a set of instants, or `undefined` when none parse. */
export function latestInstantMs(...values: readonly (string | undefined)[]): number | undefined {
  let latest: number | undefined;
  for (const value of values) {
    const parsed = instantMs(value);
    if (parsed !== undefined && (latest === undefined || parsed > latest)) latest = parsed;
  }
  return latest;
}

/** The first instant of the list that parses, in priority order. */
export function firstInstantMs(...values: readonly (string | undefined)[]): number | undefined {
  for (const value of values) {
    const parsed = instantMs(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

/** A usable reset instant: a real, finite, positive epoch. Zero (an unset field) is not "already elapsed". */
export function resetInstantMs(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

const PACIFIC = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

/** An instant the way the owner reads times: Pacific, e.g. `Nov 16, 7:40 PM PST`. */
export function pacificOf(ms: number): string {
  return PACIFIC.format(new Date(ms));
}

const PACIFIC_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Pacific calendar day an instant falls on, `YYYY-MM-DD` (the owner's day, never UTC). */
export function pacificDayOf(ms: number): string {
  return PACIFIC_DAY.format(new Date(ms));
}

/** Render epoch milliseconds back to an ISO instant. */
export function isoFromMs(value: number): string {
  return new Date(value).toISOString();
}

const PACIFIC_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

/** The time of day the owner reads, in Pacific: `14:05 PST`. */
export function pacificClockOf(ms: number): string {
  return PACIFIC_CLOCK.format(new Date(ms));
}

/** The zone the owner is read in when no device reported another. */
export const OWNER_ZONE = 'America/Los_Angeles';

/** An instant the way the owner reads a time that may be days away: weekday, date and zone, e.g. `Thu, Dec 24, 10:00 AM PST`. */
export function dayTimeOf(ms: number, zone: string = OWNER_ZONE): string {
  return zonedWords(ms, zone, true);
}
