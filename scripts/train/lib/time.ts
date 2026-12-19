/**
 * Local time in an IANA zone, from `Intl` only (Bun carries its own tz data; the box has none). Instants are `Date`s,
 * a time of day is minutes since local midnight, a "night key" names the night a moment belongs to.
 */

const MINUTE = 60_000;

interface Local {
  readonly date: string; // YYYY-MM-DD
  readonly minutes: number; // since local midnight
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatter = (zone: string): Intl.DateTimeFormat => {
  let found = formatters.get(zone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, found);
  }
  return found;
};

const partsOf = (at: Date, zone: string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(at))
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  return out;
};

export function localOf(at: Date, zone: string): Local {
  const p = partsOf(at, zone);
  const pad = (n: number | undefined, width = 2): string => String(n ?? 0).padStart(width, '0');
  return { date: `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`, minutes: (p.hour ?? 0) * 60 + (p.minute ?? 0) };
}

/** `08:30` → 510. The config reader has already checked the shape. */
export const minutesOf = (hm: string): number => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** Offset of the zone from UTC at an instant, in minutes (PST = -480). */
function offsetMinutes(at: Date, zone: string): number {
  const p = partsOf(at, zone);
  const asUtc = Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day ?? 1, p.hour ?? 0, p.minute ?? 0, p.second ?? 0);
  return Math.round((asUtc - (at.getTime() - at.getMilliseconds())) / MINUTE);
}

/** The instant at which the wall clock in `zone` reads `date` + `minutes` (the first one, across a DST jump). */
export function instantAt(date: string, minutes: number, zone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const naive = Date.UTC(y, m - 1, d, 0, minutes);
  let guess = new Date(naive - offsetMinutes(new Date(naive), zone) * MINUTE);
  guess = new Date(naive - offsetMinutes(guess, zone) * MINUTE);
  return guess;
}

/** `2026-12-18` + 1 → `2026-12-19`. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export interface Window {
  readonly zone: string;
  readonly from: string; // HH:MM, the day starts
  readonly to: string; // HH:MM, the night starts
}

export function inDay(at: Date, w: Window): boolean {
  const { minutes } = localOf(at, w.zone);
  const from = minutesOf(w.from);
  const to = minutesOf(w.to);
  return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

/** The night a moment belongs to, named by the local date the night STARTED on; undefined in the day. */
export function nightKey(at: Date, w: Window): string | undefined {
  if (inDay(at, w)) return undefined;
  const local = localOf(at, w.zone);
  // A night that crosses midnight: the part before `from` belongs to the night that started the day before.
  return local.minutes >= minutesOf(w.to) ? local.date : addDays(local.date, -1);
}

/** Has the night's cut time passed in the night this moment is in? (Undefined in the day.) */
export function nightCutPassed(at: Date, w: Window, cutAt: string): boolean | undefined {
  if (inDay(at, w)) return undefined;
  const local = localOf(at, w.zone);
  const since = (local.minutes - minutesOf(w.to) + 1440) % 1440;
  const cut = (minutesOf(cutAt) - minutesOf(w.to) + 1440) % 1440;
  return since >= cut;
}

/** The next instant, after `at`, at which the wall clock reads `hm`. */
export function nextLocalTime(at: Date, zone: string, hm: string): Date {
  const local = localOf(at, zone);
  let candidate = instantAt(local.date, minutesOf(hm), zone);
  if (candidate.getTime() <= at.getTime()) candidate = instantAt(addDays(local.date, 1), minutesOf(hm), zone);
  return candidate;
}

/** `4:40 PM` — built by hand, because newer ICU puts a narrow no-break space before PM. */
export function clockText(at: Date, zone: string): string {
  const { minutes } = localOf(at, zone);
  const h24 = Math.floor(minutes / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(minutes % 60).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'}`;
}

export const minutesBetween = (from: Date, to: Date): number => (to.getTime() - from.getTime()) / MINUTE;
export const plusMinutes = (at: Date, minutes: number): Date => new Date(at.getTime() + minutes * MINUTE);
