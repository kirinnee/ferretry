/**
 * HOW MUCH OF A WEEK IS SPENT, per hour and per day (Status part 3). A pure function of the readings of a login's week: it reads
 * nothing, stores nothing and asks nobody.
 *
 * The rules:
 *   - A login's reading is the percent of ITS week used. Only what goes ABOVE the highest reading since the last refresh counts: a
 *     fall is no use (a refresh), and a single odd low reading (99, 74, 99) is no use either, so the climb back is not counted twice.
 *   - A refresh is a moved reset time, or a fall that two readings in a row agree on (a reading with no reset time).
 *   - The points are weighed to ONE Ultra week: points x the plan's size / 10 (Ultra 10, Max 5, Pro 1: sizes are Logins' own table,
 *     \`CLAUDE_PLAN_SIZES\`, and the one table of both makers in `quota-together.ts`). A login whose size is not known adds nothing and is NAMED, never guessed.
 *   - Quarter hours, hours and days are the viewer's own (zone is a parameter): the last 24 hours in 96 quarters, 24 hours and the
 *     last 14 days, oldest first, the current quarter / hour / day last.
 */

/** The size that is "one Ultra week"; a login weighs `size / ULTRA_SIZE`. */
const ULTRA_SIZE = 10;
const QUARTER_MS = 900_000;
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

/**
 * The climbs of one login: only what goes above the highest reading since the last refresh. The readings are the ones that CHANGED
 * (an unchanged reading is not kept), so "a fall two readings agree on" is two low readings in a row, whatever their values.
 */
export function risesOf(samples: readonly BurnSample[]): readonly Rise[] {
  const ordered = [...samples].filter(sample => Number.isFinite(sample.used)).sort((a, b) => a.at - b.at);
  const rises: Rise[] = [];
  let mark: number | undefined;
  let resets: number | undefined;
  /** The first of the low readings in a row, and how many there are. */
  let lowFrom: number | undefined;
  let low = 0;
  for (const sample of ordered) {
    const moved = sample.resetsAt !== undefined && resets !== undefined && sample.resetsAt > resets + RESET_MOVED_MS;
    if (sample.resetsAt !== undefined) resets = sample.resetsAt;
    if (mark === undefined) {
      mark = sample.used;
      continue;
    }
    if (moved) {
      // A new week: the first reading of it is everything used since the refresh.
      if (sample.used > 0) rises.push({ at: sample.at, points: sample.used });
      mark = sample.used;
      low = 0;
      lowFrom = undefined;
      continue;
    }
    if (sample.used > mark) {
      rises.push({ at: sample.at, points: sample.used - mark });
      mark = sample.used;
      low = 0;
      lowFrom = undefined;
    } else if (sample.used < mark) {
      // One low reading is an odd one and changes nothing; a second low reading in a row says the week really fell: a refresh,
      // and what it climbed since the first low one was used.
      low += 1;
      lowFrom ??= sample.used;
      if (low >= 2) {
        if (sample.used > lowFrom) rises.push({ at: sample.at, points: sample.used - lowFrom });
        mark = sample.used;
        low = 0;
        lowFrom = undefined;
      }
    } else {
      low = 0;
      lowFrom = undefined;
    }
  }
  return rises;
}

export interface BurnBars {
  /** Percent of ONE Ultra week used in each of the last 96 quarter hours (24 hours), oldest first; the last is the quarter of `now`. */
  readonly quarters: readonly number[];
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
  const midnight = local - (((local % DAY_MS) + DAY_MS) % DAY_MS);
  // On the day the clocks change, midnight has another offset than `at` has: ask again at the midnight that was found.
  return midnight - offsetAt(midnight - offset, zone);
};

/** The start of the viewer's hour that holds `at`. Whole-hour zones and half-hour zones both land on their own hour. */
const hourStart = (at: number, zone: string | undefined): number => {
  const offset = offsetAt(at, zone);
  const local = at + offset;
  return local - (((local % HOUR_MS) + HOUR_MS) % HOUR_MS) - offset;
};

/** The start of the viewer's quarter hour that holds `at` (every zone's offset is a whole number of quarter hours). */
const quarterStart = (at: number, zone: string | undefined): number => {
  const offset = offsetAt(at, zone);
  const local = at + offset;
  return local - (((local % QUARTER_MS) + QUARTER_MS) % QUARTER_MS) - offset;
};

/** How far back the daemon keeps climbs for the bars: the 14 days, with a day's margin for the viewer's zone. */
const BURN_KEEP_MS = 15 * DAY_MS;

/**
 * Every login's climbs, kept for the last {@link BURN_KEEP_MS}, in TWO units that are never mixed: the logins of known size, weighed to
 * one Ultra week (`rises`, `sized` names them); and the logins whose size is not known, named (`unknownSize`) with their climbs as they
 * were read, in percent of THAT login's own week (`apart`). A login of unknown size is never guessed into the first and never missing
 * from the second: what a person used is always somewhere.
 */
export function weightedRises(
  logins: readonly BurnLogin[],
  now: number,
): {
  readonly rises: readonly Rise[];
  readonly apart: readonly Rise[];
  readonly sized: readonly string[];
  readonly unknownSize: readonly string[];
} {
  const rises: Rise[] = [];
  const apart: Rise[] = [];
  const unknown: string[] = [];
  const sized: string[] = [];
  for (const login of logins) {
    if (login.size === undefined || login.size <= 0) {
      unknown.push(login.id);
      for (const rise of risesOf(login.samples))
        if (rise.at <= now && rise.at > now - BURN_KEEP_MS) apart.push({ at: rise.at, points: rise.points });
      continue;
    }
    sized.push(login.id);
    const weight = login.size / ULTRA_SIZE;
    for (const rise of risesOf(login.samples))
      if (rise.at <= now && rise.at > now - BURN_KEEP_MS) rises.push({ at: rise.at, points: rise.points * weight });
  }
  return { rises, apart, sized, unknownSize: unknown };
}

/** The last 24 hours and the last 14 days of weighed climbs, in the viewer's zone, oldest first; the last bar is now's hour / today. */
/** When each bar starts (oldest first): the 24 hours and the 14 days of the viewer's zone, the last being now's hour and today. */
export function barStarts(
  now: number,
  zone?: string,
): { readonly quarters: readonly number[]; readonly hours: readonly number[]; readonly days: readonly number[] } {
  const thisQuarter = quarterStart(now, zone);
  const thisHour = hourStart(now, zone);
  // Days are counted back from the start of today by noon of each day, so a day that is 23 or 25 hours long is still one day.
  const today = dayStart(now, zone);
  return {
    quarters: Array.from({ length: 96 }, (_, back) => thisQuarter - back * QUARTER_MS).reverse(),
    hours: Array.from({ length: 24 }, (_, back) => hourStart(thisHour + HOUR_MS / 2 - back * HOUR_MS, zone)).reverse(),
    days: Array.from({ length: 14 }, (_, back) => dayStart(today + DAY_MS / 2 - back * DAY_MS, zone)).reverse(),
  };
}

export function barsOf(rises: readonly Rise[], now: number, zone?: string): BurnBars {
  const quarters = new Array<number>(96).fill(0);
  const hours = new Array<number>(24).fill(0);
  const days = new Array<number>(14).fill(0);
  const thisQuarter = quarterStart(now, zone);
  const thisHour = hourStart(now, zone);
  const { days: starts } = barStarts(now, zone);
  for (const rise of rises) {
    if (rise.at > now) continue;
    const quarterBack = Math.round((thisQuarter - quarterStart(rise.at, zone)) / QUARTER_MS);
    if (quarterBack >= 0 && quarterBack < 96)
      quarters[95 - quarterBack] = (quarters[95 - quarterBack] ?? 0) + rise.points;
    const hourBack = Math.round((thisHour - hourStart(rise.at, zone)) / HOUR_MS);
    if (hourBack >= 0 && hourBack < 24) hours[23 - hourBack] = (hours[23 - hourBack] ?? 0) + rise.points;
    const dayAt = starts.findLastIndex(start => start <= rise.at);
    if (dayAt >= 0) days[dayAt] = (days[dayAt] ?? 0) + rise.points;
  }
  return { quarters, hours, days };
}

/** Which quarter, hour and day bar hold `at` (the last bar is now's quarter / hour / today); absent where it is outside the bars. */
function markIndexes(
  at: number,
  now: number,
  zone?: string,
): { readonly quarter?: number; readonly hour?: number; readonly day?: number } {
  const { quarters, hours, days } = barsOf([{ at, points: 1 }], now, zone);
  const quarter = quarters.indexOf(1);
  const hour = hours.indexOf(1);
  const day = days.indexOf(1);
  return {
    ...(quarter < 0 ? {} : { quarter }),
    ...(hour < 0 ? {} : { hour }),
    ...(day < 0 ? {} : { day }),
  };
}

/**
 * The first quarter, hour and day bar that are read (the bar that holds `since` counts as read); 96, 24 and 14 where nothing is.
 * A bar before it is drawn as not read, never as nothing used.
 */
export function firstRead(
  since: number | undefined,
  now: number,
  zone?: string,
): { readonly quarter: number; readonly hour: number; readonly day: number } {
  if (since === undefined || since > now) return { quarter: 96, hour: 24, day: 14 };
  const marks = markIndexes(since, now, zone);
  return { quarter: marks.quarter ?? 0, hour: marks.hour ?? 0, day: marks.day ?? 0 };
}

/**
 * "In the last 7 full days you used N": what the last FINISHED days spent, in points of an Ultra week, and how many days that is (up to
 * 7). Today so far is left out (it would make every morning's number too small), and so is the first day that was read, which is partial:
 * the finished days are bars 6 to 12 of the 14, whole from the bar after `firstDay`. `undefined` where no full day was read yet.
 */
export function fullDaysUsed(
  days: readonly number[],
  firstDay: number,
): { readonly count: number; readonly points: number } | undefined {
  if (days.length !== 14) return undefined;
  const from = Math.max(6, firstDay + 1);
  if (from > 12) return undefined;
  return { count: 13 - from, points: days.slice(from, 13).reduce((sum, day) => sum + day, 0) };
}
