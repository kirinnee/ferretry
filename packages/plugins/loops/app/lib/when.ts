/**
 * EVERY TIME THE LOOPS SCREENS SHOW, in the viewer's zone and never UTC (an instant is stored; a screen formats it). All
 * formatting goes through `Intl` with an explicit `timeZone`, so a daylight-saving change is the platform's arithmetic, not ours.
 */

const LOCALE = 'en-US';

/** The zone this browser lives in; a loop's own zone is shown only where it differs. */
export const viewerZone = (): string => new Intl.DateTimeFormat(LOCALE).resolvedOptions().timeZone;

const partsOf = (ms: number, zone: string): Record<string, number> => {
  const parts = new Intl.DateTimeFormat(LOCALE, {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms));
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
};

/** How far `zone`'s wall clock is ahead of UTC at `ms`, in milliseconds (whole seconds). */
const offsetMs = (ms: number, zone: string): number => {
  const p = partsOf(ms, zone);
  return (
    Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day ?? 1, p.hour ?? 0, p.minute ?? 0, p.second ?? 0) -
    Math.floor(ms / 1000) * 1000
  );
};

/** When the day that contains `nowMs` began in `zone`, as an ISO instant: what the daemon counts "today" from. */
export const dayStart = (nowMs: number, zone: string): string => {
  const p = partsOf(nowMs, zone);
  const wall = Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day ?? 1);
  // Two steps: the offset at midnight is not the offset now when the clocks changed in between.
  const guess = wall - offsetMs(nowMs, zone);
  return new Date(wall - offsetMs(guess, zone)).toISOString();
};

const dayNumber = (ms: number, zone: string): number => {
  const p = partsOf(ms, zone);
  return Math.floor(Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day ?? 1) / 86_400_000);
};

const clock = (ms: number, zone: string, withZone: boolean): string =>
  new Intl.DateTimeFormat(LOCALE, {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    ...(withZone ? { timeZoneName: 'short' as const } : {}),
  }).format(new Date(ms));

/**
 * `9:00 AM` today, `tomorrow 9:00 AM`, `Mon, Dec 14 9:00 AM` after that, and `yesterday 9:00 AM` / the date for the past.
 * `withZone` adds the zone's short name (`PST`, `PDT`) so a loop page can say which one the clock is on.
 */
export const formatWhen = (instant: string, nowMs: number, zone: string, withZone = false): string => {
  const ms = Date.parse(instant);
  const time = clock(ms, zone, withZone);
  const gap = dayNumber(ms, zone) - dayNumber(nowMs, zone);
  if (gap === 0) return time;
  if (gap === 1) return `tomorrow ${time}`;
  if (gap === -1) return `yesterday ${time}`;
  const date = new Intl.DateTimeFormat(LOCALE, {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(ms));
  return `${date} ${time}`;
};

/** `12 min`, `1 h 05 min`, `45 s`: how long a run took. */
export const formatSpan = (fromInstant: string, toInstant: string): string => {
  const seconds = Math.max(0, Math.round((Date.parse(toInstant) - Date.parse(fromInstant)) / 1000));
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${String(minutes)} min`
    : `${String(Math.floor(minutes / 60))} h ${String(minutes % 60).padStart(2, '0')} min`;
};

/** `9:00 AM` for a clock written as hour and minute (a cron field), with no zone arithmetic. */
export const clockWords = (hour: number, minute: number): string =>
  `${String(hour % 12 === 0 ? 12 : hour % 12)}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
