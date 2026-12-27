/**
 * HOW MUCH OF A WEEK IS SPENT, per hour and per day (Status part 3). A pure function of the readings of a login's week: it reads
 * nothing, stores nothing and asks nobody.
 *
 * The rules:
 *   - A login's reading is the percent of ITS week used. Only what goes ABOVE the highest reading since the last refresh counts: a
 *     fall is no use (a refresh), and a single odd low reading (99, 74, 99) is no use either, so the climb back is not counted twice.
 *   - A refresh is a moved reset time, or a fall that two readings in a row agree on (a reading with no reset time).
 *   - The points are weighed to ONE Ultra week: points x the plan's size / 10 (Ultra 10, Max 5, Pro 1: sizes are Logins' own table,
 *     \`CLAUDE_PLAN_SIZES\`). A login whose size is not known adds nothing and is NAMED, never guessed.
 *   - Hours and days are the viewer's own (zone is a parameter), the last 24 hours and the last 14 days, oldest first, the current
 *     hour / day last.
 */

/** The size that is "one Ultra week"; a login weighs `size / ULTRA_SIZE`. */
const ULTRA_SIZE = 10;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A reset time that moves later by more than this is a refresh (a reading's own wobble is minutes, a week is days). */
const RESET_MOVED_MS = HOUR_MS;

export interface BurnSample {
  readonly at: number;
  /** Whole or fractional percent of the login's week USED. */
  readonly used: number;
  readonly resetsAt?: number;
}

export interface BurnLogin {
  readonly id: string;
  /** The plan size next to Pro (1, 5, 10); absent = not known. */
  readonly size?: number;
  readonly samples: readonly BurnSample[];
}

/** One climb above the highest reading: when it was read and how many points of the login's own week. */
export interface Rise {
  readonly at: number;
  readonly points: number;
}

/** The climbs of one login: only what goes above the highest reading since the last refresh. */
export function risesOf(samples: readonly BurnSample[]): readonly Rise[] {
  const ordered = [...samples].filter(sample => Number.isFinite(sample.used)).sort((a, b) => a.at - b.at);
  const rises: Rise[] = [];
  let mark: number | undefined;
  let resets: number | undefined;
  let low = 0;
  for (const sample of ordered) {
    const moved = sample.resetsAt !== undefined && resets !== undefined && sample.resetsAt > resets + RESET_MOVED_MS;
    if (sample.resetsAt !== undefined) resets = sample.resetsAt;
    if (mark === undefined || moved) {
      mark = sample.used;
      low = 0;
      continue;
    }
    if (sample.used > mark) {
      rises.push({ at: sample.at, points: sample.used - mark });
      mark = sample.used;
      low = 0;
    } else if (sample.used < mark) {
      // One low reading is an odd one and changes nothing; a second low reading in a row says the week really fell: a refresh.
      low += 1;
      if (low >= 2) {
        mark = sample.used;
        low = 0;
      }
    } else {
      low = 0;
    }
  }
  return rises;
}

export interface BurnBars {
  /** Percent of ONE Ultra week used in each of the last 24 hours, oldest first; the last is the hour of `now`. */
  readonly hours: readonly number[];
  /** The same for the last 14 days (the viewer's days); the last is today so far. */
  readonly days: readonly number[];
}

/** The offset of a zone from UTC at an instant, in ms (Intl, so daylight time is the zone's own). */
function offsetAt(at: number, zone: string | undefined): number {
  if (zone === undefined) return -new Date(at).getTimezoneOffset() * 60_000;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at);
  const part = (type: string): number => Number(parts.find(candidate => candidate.type === type)?.value ?? 0);
  const local = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return local - Math.floor(at / 1000) * 1000;
}

/** The start of the viewer's day that holds `at`, as an instant. */
const dayStart = (at: number, zone: string | undefined): number => {
  const offset = offsetAt(at, zone);
  const local = at + offset;
  return local - (((local % DAY_MS) + DAY_MS) % DAY_MS) - offset;
};

/** The start of the viewer's hour that holds `at`. Whole-hour zones and half-hour zones both land on their own hour. */
const hourStart = (at: number, zone: string | undefined): number => {
  const offset = offsetAt(at, zone);
  const local = at + offset;
  return local - (((local % HOUR_MS) + HOUR_MS) % HOUR_MS) - offset;
};

/** How far back the daemon keeps climbs for the bars: the 14 days, with a day's margin for the viewer's zone. */
export const BURN_KEEP_MS = 15 * DAY_MS;

/** The end of the double quota (3 Jan 2027, 4 PM Pacific): the bars draw one thin mark there. */
export const DOUBLE_QUOTA_ENDS = Date.parse('2027-01-03T16:00:00-08:00');

/** Every login's climbs, weighed to one Ultra week and kept for the last {@link BURN_KEEP_MS}; a login of unknown size is named, not counted. */
export function weightedRises(
  logins: readonly BurnLogin[],
  now: number,
): { readonly rises: readonly Rise[]; readonly unknownSize: readonly string[] } {
  const rises: Rise[] = [];
  const unknown: string[] = [];
  for (const login of logins) {
    if (login.size === undefined || login.size <= 0) {
      unknown.push(login.id);
      continue;
    }
    const weight = login.size / ULTRA_SIZE;
    for (const rise of risesOf(login.samples))
      if (rise.at <= now && rise.at > now - BURN_KEEP_MS) rises.push({ at: rise.at, points: rise.points * weight });
  }
  return { rises, unknownSize: unknown };
}

/** The last 24 hours and the last 14 days of weighed climbs, in the viewer's zone, oldest first; the last bar is now's hour / today. */
export function barsOf(rises: readonly Rise[], now: number, zone?: string): Pick<BurnBars, 'hours' | 'days'> {
  const hours = new Array<number>(24).fill(0);
  const days = new Array<number>(14).fill(0);
  const thisHour = hourStart(now, zone);
  // Days are counted back from the start of today by noon of each day, so a day that is 23 or 25 hours long is still one day.
  const today = dayStart(now, zone);
  const starts = Array.from({ length: 14 }, (_, back) => dayStart(today + DAY_MS / 2 - back * DAY_MS, zone)).reverse();
  for (const rise of rises) {
    if (rise.at > now) continue;
    const hourBack = Math.round((thisHour - hourStart(rise.at, zone)) / HOUR_MS);
    if (hourBack >= 0 && hourBack < 24) hours[23 - hourBack] = (hours[23 - hourBack] ?? 0) + rise.points;
    const dayAt = starts.findLastIndex(start => start <= rise.at);
    if (dayAt >= 0) days[dayAt] = (days[dayAt] ?? 0) + rise.points;
  }
  return { hours, days };
}

/** Which hour bar and which day bar hold `at` (the last bar is now's hour / today); absent where it is outside the bars. */
export function markIndexes(at: number, now: number, zone?: string): { readonly hour?: number; readonly day?: number } {
  const { hours, days } = barsOf([{ at, points: 1 }], now, zone);
  const hour = hours.indexOf(1);
  const day = days.indexOf(1);
  return { ...(hour < 0 ? {} : { hour }), ...(day < 0 ? {} : { day }) };
}

/** "At this speed the week needs N Ultras, you have M": the days' mean times 7 over one Ultra week, against the Ultra weeks you hold. */
export function ultrasNeeded(
  bars: Pick<BurnBars, 'days'>,
  held: number,
): { readonly needed: number; readonly have: number } | undefined {
  const spent = bars.days.slice(-7);
  if (spent.length === 0) return undefined;
  const perWeek = spent.reduce((sum, day) => sum + day, 0);
  return { needed: perWeek / 100, have: held };
}
