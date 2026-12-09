/**
 * THE CRON CLOCK (PLAN §5 step 2): five fields in a zone, read as INSTANTS. Pure: it reads a spec, a zone name and numbers.
 *
 * The runner does not tick a UTC minute matcher. It computes `nextSlot` and wakes at it, so the two awkward days of a zone are
 * decided HERE, once and in tests:
 *  - spring forward (the wall time does not exist): the slot runs ONCE, at the first valid instant after the gap;
 *  - fall back (the wall time happens twice): the slot runs ONCE, the FIRST time. The second 02:30 is never a slot.
 * Every wall time resolves to exactly one instant, never a later one than the first it has, so resolving wall times in order gives
 * instants that never go backwards and the first one after a given instant is the answer.
 */
import { err, ok, type Result } from '@ferretry/std';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How many days ahead a slot is searched (29 February needs up to eight years). */
const HORIZON_DAYS = 366 * 9;
/** How many slots `latestSlotAtOrBefore` walks before it starts again from a day back. */
const WALK_CAP = 20_000;

export interface CronSpec {
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly days: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  /** 0 is Sunday (7 is read as 0). */
  readonly dow: ReadonlySet<number>;
  /** The day-of-month / day-of-week field was `*` or `?`: with both restricted a day matches EITHER (cron's rule). */
  readonly domStar: boolean;
  readonly dowStar: boolean;
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DOW_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

interface FieldRange {
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly names?: readonly string[];
  readonly nameBase?: number;
}

const value = (text: string, range: FieldRange): number | undefined => {
  const named = range.names?.indexOf(text.toUpperCase()) ?? -1;
  if (named >= 0) return named + (range.nameBase ?? 0);
  return /^[0-9]{1,2}$/u.test(text) ? Number(text) : undefined;
};

const field = (text: string, range: FieldRange): Result<{ set: Set<number>; star: boolean }, string> => {
  const set = new Set<number>();
  const star = text === '*' || text === '?';
  if (text === '') return err(`${range.name} is empty`);
  for (const part of text.split(',')) {
    const [body = '', stepText, ...extra] = part.split('/');
    if (extra.length > 0 || body === '') return err(`${range.name} has a bad part "${part}"`);
    const step = stepText === undefined ? 1 : /^[0-9]{1,3}$/u.test(stepText) ? Number(stepText) : 0;
    if (step < 1) return err(`${range.name} has a bad step "${part}"`);
    let from: number | undefined;
    let to: number | undefined;
    if (body === '*' || body === '?') {
      from = range.min;
      to = range.max;
    } else {
      const [low = '', high, ...more] = body.split('-');
      if (more.length > 0) return err(`${range.name} has a bad range "${part}"`);
      from = value(low, range);
      to = high === undefined ? (stepText === undefined ? from : range.max) : value(high, range);
    }
    if (from === undefined || to === undefined) return err(`${range.name} has a bad value "${part}"`);
    // Sunday is 0 and 7: fold the top of the day-of-week range before it is judged.
    const top = range.name === 'day of week' && to === 7 ? 7 : range.max;
    if (from < range.min || to > top || from > to) return err(`${range.name} is out of range in "${part}"`);
    for (let next = from; next <= to; next += step) set.add(range.name === 'day of week' && next === 7 ? 0 : next);
  }
  return ok({ set, star });
};

export const parseCron = (text: string): Result<CronSpec, string> => {
  const fields = text.trim().split(/\s+/u);
  if (fields.length !== 5) return err('a cron is five fields');
  const [minute, hour, day, month, dow] = fields as [string, string, string, string, string];
  const parsed = [
    field(minute, { name: 'minute', min: 0, max: 59 }),
    field(hour, { name: 'hour', min: 0, max: 23 }),
    field(day, { name: 'day of month', min: 1, max: 31 }),
    field(month, { name: 'month', min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 }),
    field(dow, { name: 'day of week', min: 0, max: 6, names: DOW_NAMES, nameBase: 0 }),
  ] as const;
  for (const each of parsed) if (!each.ok) return err(each.error);
  const [m, h, d, mo, w] = parsed.map(each => (each.ok ? each.value : { set: new Set<number>(), star: false })) as [
    { set: Set<number>; star: boolean },
    { set: Set<number>; star: boolean },
    { set: Set<number>; star: boolean },
    { set: Set<number>; star: boolean },
    { set: Set<number>; star: boolean },
  ];
  return ok({
    minutes: m.set,
    hours: h.set,
    days: d.set,
    months: mo.set,
    dow: w.set,
    domStar: d.star,
    dowStar: w.star,
  });
};

// ── the zone ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatterOf = (zone: string): Intl.DateTimeFormat => {
  let found = formatters.get(zone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, found);
  }
  return found;
};

interface Wall {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const wallOf = (ms: number, zone: string): Wall & { readonly second: number } => {
  const parts: Record<string, number> = {};
  for (const part of formatterOf(zone).formatToParts(new Date(ms)))
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  return {
    year: parts.year ?? 1970,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
};

const asUtc = (wall: Wall & { readonly second?: number }): number =>
  Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second ?? 0);

/** The zone's offset from UTC at an instant, in ms (the wall clock as if it were UTC, minus the instant). */
const offsetAt = (ms: number, zone: string): number => asUtc(wallOf(ms, zone)) - Math.floor(ms / 1000) * 1000;

const sameWall = (a: Wall, b: Wall): boolean =>
  a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;

/** The first instant at or after `from` whose offset is `target` (a gap's far edge), to the second. */
const transitionInto = (from: number, to: number, target: number, zone: string): number => {
  let low = from;
  let high = to;
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (offsetAt(middle, zone) === target) high = middle;
    else low = middle;
  }
  return high;
};

/** A wall time as ONE instant: the first one it has; when it has none (a gap), the first valid instant after the gap. */
const resolve = (wall: Wall, zone: string): number => {
  const naive = asUtc(wall);
  const before = offsetAt(naive - DAY, zone);
  const after = offsetAt(naive + DAY, zone);
  const valid = [before, after]
    .map(offset => naive - offset)
    .filter(instant => sameWall(wallOf(instant, zone), wall))
    .sort((a, b) => a - b);
  const first = valid[0];
  return first ?? transitionInto(naive - DAY - before, naive + DAY - after, after, zone);
};

// ── slots ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const dayMatches = (spec: CronSpec, year: number, month: number, day: number): boolean => {
  if (!spec.months.has(month)) return false;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const byDay = spec.days.has(day);
  const byWeekday = spec.dow.has(weekday);
  if (!spec.domStar && !spec.dowStar) return byDay || byWeekday;
  return (spec.domStar || byDay) && (spec.dowStar || byWeekday);
};

const sorted = (set: ReadonlySet<number>): readonly number[] => [...set].sort((a, b) => a - b);

/** The first slot STRICTLY after `afterMs`, as an instant; `undefined` when the spec never fires within nine years. */
export const nextSlot = (spec: CronSpec, zone: string, afterMs: number): number | undefined => {
  const hours = sorted(spec.hours);
  const minutes = sorted(spec.minutes);
  const start = wallOf(afterMs, zone);
  const origin = Date.UTC(start.year, start.month - 1, start.day);
  // A wall time before the wall clock of `afterMs` never resolves to an instant after it (resolution never goes backwards), so it is skipped unresolved.
  const floor = asUtc({ ...start, second: 0 });
  for (let offset = 0; offset <= HORIZON_DAYS + 2; offset += 1) {
    const day = new Date(origin + offset * DAY);
    const year = day.getUTCFullYear();
    const month = day.getUTCMonth() + 1;
    const date = day.getUTCDate();
    if (!dayMatches(spec, year, month, date)) continue;
    for (const hour of hours)
      for (const minute of minutes) {
        if (Date.UTC(year, month - 1, date, hour, minute) < floor) continue;
        const instant = resolve({ year, month, day: date, hour, minute }, zone);
        if (instant > afterMs) return instant;
      }
  }
  return undefined;
};

/** `2026-12-09T09:00-08:00`: the slot's local time and offset. It is the slot's trigger key. */
export const slotKey = (ms: number, zone: string): string => {
  const wall = wallOf(ms, zone);
  const two = (n: number): string => String(n).padStart(2, '0');
  const offsetMinutes = Math.round(offsetAt(ms, zone) / MINUTE);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absolute = Math.abs(offsetMinutes);
  return `${String(wall.year).padStart(4, '0')}-${two(wall.month)}-${two(wall.day)}T${two(wall.hour)}:${two(wall.minute)}${sign}${two(Math.floor(absolute / 60))}:${two(absolute % 60)}`;
};

/**
 * Missed while down: of every slot after `afterMs` that is already due at `nowMs`, only the LATEST (a backfill storm never
 * happens). The walk is bounded; a spec dense enough to hit the bound looks only at the last day.
 */
export const latestSlotAtOrBefore = (
  spec: CronSpec,
  zone: string,
  afterMs: number,
  nowMs: number,
): number | undefined => {
  let latest: number | undefined;
  let cursor = afterMs;
  for (let step = 0; step < WALK_CAP; step += 1) {
    const slot = nextSlot(spec, zone, cursor);
    if (slot === undefined || slot > nowMs) return latest;
    latest = slot;
    cursor = slot;
  }
  return latestSlotAtOrBefore(spec, zone, Math.max(afterMs, nowMs - DAY), nowMs);
};
