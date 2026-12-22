/** Calendar days on a time zone's own wall clock. */

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone: building one costs far more than using it, and a group-by asks once per row. */
function formatterFor(zone: string): Intl.DateTimeFormat {
  const known = formatters.get(zone);
  if (known !== undefined) return known;
  const made = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  formatters.set(zone, made);
  return made;
}

/** Stricter than the config's own check: an abbreviation such as `EST` hides which rules apply. */
export function isInsightsZone(name: string): boolean {
  if (name === 'UTC') return true;
  if (name.trim() !== name || !name.includes('/')) return false;
  try {
    const { timeZone } = formatterFor(name).resolvedOptions();
    return timeZone.includes('/') || timeZone === 'UTC';
  } catch {
    return false;
  }
}

/** What the zone's clock shows at an instant, written as if it were UTC. */
function wallMs(epochMs: number, zone: string): number {
  const part: Record<string, string> = {};
  for (const { type, value } of formatterFor(zone).formatToParts(epochMs)) part[type] = value;
  return Date.parse(
    `${part['year']?.padStart(4, '0')}-${part['month']}-${part['day']}T${part['hour']}:${part['minute']}:${part['second']}Z`,
  );
}

const dateOf = (epochMs: number): string => new Date(epochMs).toISOString().slice(0, 10);

export function zonedDay(instant: string, zone: string): string | null {
  const at = Date.parse(instant);
  return Number.isFinite(at) ? dateOf(wallMs(at, zone)) : null;
}

/** The Monday of the instant's week. */
export function zonedWeek(instant: string, zone: string): string | null {
  const day = zonedDay(instant, zone);
  if (day === null) return null;
  const midnight = Date.parse(day);
  return dateOf(midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * DAY_MS);
}

/** The first instant of a date on the zone's clock. Where the clock skips midnight, that is the first minute after it. */
export function zonedMidnight(epochMs: number, zone: string): number {
  const date = dateOf(epochMs);
  const wall = Date.parse(date);
  const offsetAt = (at: number): number => wallMs(at, zone) - Math.floor(at / 1_000) * 1_000;
  const dayAt = (at: number): string => dateOf(wallMs(at, zone));
  let start = wall - offsetAt(wall);
  start = wall - offsetAt(start);
  while (dayAt(start) < date) start += 60_000;
  while (dayAt(start - 60_000) >= date) start -= 60_000;
  return start;
}
