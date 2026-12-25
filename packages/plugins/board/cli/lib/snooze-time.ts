/**
 * The time a person or a ferret types for `fy task snooze --until`, read as an instant in the zone this computer runs in. The day is
 * set on the calendar and never by adding hours, so 9 AM stays 9 AM across a change to or from summer time. Anything it does not
 * know is refused with the forms on offer: a guess would wake a task at a time nobody meant.
 */
const FORMS = '"Mon 9 AM", "28 Dec 9:00", "tomorrow 9 AM", "17:00", "in 3h" or an ISO time (2026-12-28T09:00)';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const UNIT_MS: Readonly<Record<string, number>> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

const RELATIVE = /^in\s+(\d{1,4})\s*([mhdw])$/u;
const ISO = /^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?$/u;
const CLOCK = /^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?$/u;
const MONTH_DAY = /^(?:([a-z]{3})[a-z]*\s+(\d{1,2})|(\d{1,2})\s+([a-z]{3})[a-z]*)$/u;
/** A date this far ahead was most likely meant for a day that has passed. */
const FAR_AHEAD_MS = 180 * 86_400_000;

interface Clock {
  readonly hour: number;
  readonly minute: number;
}

const clockOf = (text: string): Clock | undefined => {
  const match = CLOCK.exec(text);
  if (match === null) return undefined;
  const [, hours, minutes, half] = match;
  // A bare number ("9") may be a day of the month: a clock time has minutes or AM/PM.
  if (minutes === undefined && half === undefined) return undefined;
  const typed = Number(hours);
  if (half === undefined) return typed > 23 ? undefined : { hour: typed, minute: Number(minutes) };
  if (typed < 1 || typed > 12) return undefined;
  return { hour: (typed % 12) + (half === 'pm' ? 12 : 0), minute: Number(minutes ?? 0) };
};

const dayAt = (now: Date, ahead: number, clock: Clock): Date =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead, clock.hour, clock.minute);

const monthDay = (text: string): { readonly month: number; readonly day: number } | undefined => {
  const match = MONTH_DAY.exec(text);
  if (match === null) return undefined;
  const month = MONTHS.findIndex(name => name === (match[1] ?? match[4]));
  return month < 0 ? undefined : { month, day: Number(match[2] ?? match[3]) };
};

/** The day the words name, at that time; `undefined` for words that name no day. */
const namedDay = (words: string, clock: Clock, now: Date): Date | undefined => {
  if (words === '' || words === 'today') {
    const today = dayAt(now, 0, clock);
    return words === '' && today <= now ? dayAt(now, 1, clock) : today;
  }
  if (words === 'tomorrow') return dayAt(now, 1, clock);
  const weekday = DAYS.findIndex((day, index) => words === day || words === DAY_NAMES[index]);
  if (weekday >= 0) {
    const ahead = (weekday - now.getDay() + 7) % 7;
    const next = dayAt(now, ahead, clock);
    return next <= now ? dayAt(now, ahead + 7, clock) : next;
  }
  const date = monthDay(words);
  if (date === undefined) return undefined;
  const inYear = (year: number): Date => new Date(year, date.month, date.day, clock.hour, clock.minute);
  const thisYear = inYear(now.getFullYear());
  // "31 Feb" would roll over into March: it names no day.
  if (thisYear.getMonth() !== date.month && inYear(now.getFullYear() + 1).getMonth() !== date.month) return undefined;
  const nextYear = inYear(now.getFullYear() + 1);
  return thisYear <= now && nextYear.getTime() - now.getTime() < FAR_AHEAD_MS ? nextYear : thisYear;
};

const instantOf = (value: string, nowMs: number): Date | undefined => {
  const relative = RELATIVE.exec(value);
  if (relative !== null) return new Date(nowMs + Number(relative[1]) * (UNIT_MS[relative[2] ?? ''] ?? Number.NaN));
  if (ISO.test(value)) return new Date(value.toUpperCase());
  const words = value.split(' ');
  // The clock is the last word, or the last two ("9 am").
  for (const taken of [2, 1]) {
    const clock = clockOf(words.slice(-taken).join(' '));
    if (clock === undefined || words.length < taken) continue;
    return namedDay(words.slice(0, -taken).join(' '), clock, new Date(nowMs));
  }
  return undefined;
};

/** The instant the words name, as ISO. A time that has passed is refused. */
export const parseSnoozeTime = (raw: string, nowMs: number): string => {
  const value = raw.trim().toLowerCase().replace(/,/gu, ' ').replace(/\s+/gu, ' ').replace(/ at /u, ' ');
  const at = instantOf(value, nowMs);
  if (at === undefined || !Number.isFinite(at.getTime()))
    throw new Error(`--until "${raw.trim()}" is not a time: use ${FORMS}`);
  if (at.getTime() <= nowMs) throw new Error(`--until "${raw.trim()}" has passed: name a time ahead`);
  return at.toISOString();
};
