import { z } from 'zod';
import type { Brand } from './brand.ts';

/**
 * An instant: an ISO-8601 UTC string (`2026-11-06T09:00:00.000Z`), the one spelling stored and compared
 * (docs/standards/datetime). Parse with {@link InstantSchema}; never build one by string concatenation.
 */
export type Instant = Brand<string, 'Instant'>;

/** Parses an offset-bearing ISO instant and canonicalises it to UTC, so equal moments compare equal. */
export const InstantSchema = z.iso
  .datetime({ offset: true })
  .transform(value => new Date(value).toISOString() as Instant);

export function instantFromEpochMs(ms: number): Instant {
  return new Date(ms).toISOString() as Instant;
}

export function epochMs(instant: Instant): number {
  return Date.parse(instant);
}

/** A span of time in whole milliseconds. Never a wall-clock reading. */
export type Duration = Brand<number, 'Duration'>;

export const DurationSchema = z
  .number()
  .int()
  .nonnegative()
  .transform(value => value as Duration);

export const milliseconds = (n: number): Duration => Math.max(0, Math.round(n)) as Duration;
export const seconds = (n: number): Duration => milliseconds(n * 1000);
export const minutes = (n: number): Duration => seconds(n * 60);
export const hours = (n: number): Duration => minutes(n * 60);

export function addDuration(instant: Instant, duration: Duration): Instant {
  return instantFromEpochMs(epochMs(instant) + duration);
}

export function between(earlier: Instant, later: Instant): Duration {
  return milliseconds(epochMs(later) - epochMs(earlier));
}

export function isBefore(a: Instant, b: Instant): boolean {
  return epochMs(a) < epochMs(b);
}

const DATE =
  '(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))';
const TIME = '(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d+)?)?';
const OFFSET = '(?:Z|([+-](?:[01]\\d|2[0-3]):[0-5]\\d))';
const ISO_INSTANT = new RegExp(`^${DATE}T(?:${TIME}${OFFSET})$`);

/** The same accepted set as {@link InstantSchema}, without zod (for workers that must not load it). */
export const isIsoInstant = (value: string): boolean => ISO_INSTANT.test(value);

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
