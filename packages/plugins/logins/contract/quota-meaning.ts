/**
 * WHAT A QUOTA NUMBER MEANS NOW: the one function every surface asks (the Logins page, Status, `fy login`, and the bars, rings and
 * pickers after them), so one stored number is one sentence everywhere. A pure function of the window, the time it was read and
 * the clock; it reads nothing, stores nothing and asks nobody (no maker, no ferret).
 *
 * The four meanings (owner, Dec 30: "one record per login"):
 *   - live        a number, read at a time that is said ("18% used, read 9 h ago"): never blank, never drawn as fresh when it is not;
 *   - refilled    a number whose window has reset since it was read ("refilled at 5:00 AM, not read since"): NEVER drawn as the percent
 *                 it had (that is no longer true) and NEVER as 100% left (nobody read it);
 *   - never-read  nothing was ever read for this login;
 *   - no-number   a read happened but this window is not in it ("read 9 h ago, no number"): not zero, not never.
 */
import type { LoginUsageWindow } from './wire.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How long each window runs, for a reading that named no refill time: it is believed that long and no longer. */
const RUNS_MS = { fiveHour: 5 * HOUR_MS, weekly: 7 * DAY_MS } as const;

/** Which of a login's two windows a number belongs to. */
export type QuotaWindowName = keyof typeof RUNS_MS;

export type QuotaMeaning =
  | {
      readonly kind: 'live';
      /** Whole percent used, as the window says it. */
      readonly usedPercent: number;
      readonly resetsAt?: number;
      /** "9 h ago": how old the reading is. Said whatever its size; absent only for a number that carries no time at all. */
      readonly age?: string;
    }
  | { readonly kind: 'refilled'; readonly resetsAt: number }
  | { readonly kind: 'never-read' }
  | { readonly kind: 'no-number'; readonly age: string };

/** "just now", "4 min ago", "9 h ago", "3 days ago": the age of a reading, always said. `undefined` when nobody knows when it was read. */
export function readAge(readAt: string | number | undefined, nowMs: number): string | undefined {
  const at = typeof readAt === 'number' ? readAt : readAt === undefined ? Number.NaN : Date.parse(readAt);
  if (Number.isNaN(at)) return undefined;
  const gone = Math.max(0, nowMs - at);
  if (gone < MINUTE_MS) return 'just now';
  if (gone < HOUR_MS) return `${String(Math.floor(gone / MINUTE_MS))} min ago`;
  if (gone < DAY_MS) return `${String(Math.floor(gone / HOUR_MS))} h ago`;
  const days = Math.floor(gone / DAY_MS);
  return `${String(days)} ${days === 1 ? 'day' : 'days'} ago`;
}

/** What one window of a login means now, given when it was read (`usage.at` of the row). */
export function quotaMeaning(
  window: LoginUsageWindow,
  readAt: string | undefined,
  nowMs: number,
  name: QuotaWindowName,
): QuotaMeaning {
  const age = readAge(readAt, nowMs);
  if (window.usedPercent === undefined) return age === undefined ? { kind: 'never-read' } : { kind: 'no-number', age };
  const resets = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  const refills = Number.isNaN(resets) ? Date.parse(readAt ?? '') + RUNS_MS[name] : resets;
  if (refills <= nowMs) return { kind: 'refilled', resetsAt: refills };
  return {
    kind: 'live',
    usedPercent: Math.min(100, Math.round(window.usedPercent)),
    ...(Number.isNaN(resets) ? {} : { resetsAt: resets }),
    ...(age === undefined ? {} : { age }),
  };
}

/** "5:00 AM" for today, "Wed 5:00 AM" for another day this week, "Dec 9, 11:00 AM" past six days back, in the zone given (the machine's own where none is). */
function refillWhen(at: number, nowMs: number, zone: string | undefined): string {
  const options = zone === undefined ? {} : { timeZone: zone };
  const part = (format: Intl.DateTimeFormatOptions, value: number): string =>
    new Intl.DateTimeFormat('en-US', { ...options, ...format }).format(value).replace(/\u202f/gu, ' ');
  const time = part({ hour: 'numeric', minute: '2-digit' }, at);
  const sameDay =
    part({ year: 'numeric', month: 'numeric', day: 'numeric' }, at) ===
    part({ year: 'numeric', month: 'numeric', day: 'numeric' }, nowMs);
  if (sameDay) return time;
  if (nowMs - at > 6 * DAY_MS) return `${part({ month: 'short', day: 'numeric' }, at)}, ${time}`;
  return `${part({ weekday: 'short' }, at)} ${time}`;
}

/** The sentence for a meaning: the number and its age, or why there is none. No label and no reset time: the surface adds those. */
export function quotaWords(meaning: QuotaMeaning, nowMs: number, zone?: string): string {
  switch (meaning.kind) {
    case 'live':
      // A number that carries no time is still a number somebody read: it says so, and does not claim to be fresh.
      return `${String(meaning.usedPercent)}% used, ${meaning.age === undefined ? 'read time not known' : `read ${meaning.age}`}`;
    case 'refilled':
      return `refilled at ${refillWhen(meaning.resetsAt, nowMs, zone)}, not read since`;
    case 'never-read':
      return 'never read';
    case 'no-number':
      return `read ${meaning.age}, no number`;
  }
}
