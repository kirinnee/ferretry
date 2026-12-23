/**
 * HOW THE TIME PAGE SPELLS A NUMBER. Durations read `1 h 37 min`, `8.6 min`, `40 s`; times are in the zone Insights counts days
 * in (the machine's or the one the person chose). Pure and total.
 */

/** `40 s`, `8.6 min`, `37 min`, `1 h 37 min`, `5 h`. Never `60 s` or `1 h 60 min`. */
/** A duration is never broken across two lines: "1 h 10 min" holds a no-break space inside each part and between the parts. */
export const keepTogether = (text: string): string =>
  text.replace(/\d+(?:\.\d)? (?:h|min|s)\b(?: \d+ (?:min|s)\b)?/g, part => part.replaceAll(' ', '\u00a0'));

export function formatDuration(ms: number): string {
  const whole = Math.max(0, Math.round(ms));
  const seconds = Math.round(whole / 1_000);
  // something is never "0 s": under half a second it is said as it is
  if (whole > 0 && seconds === 0) return 'under 1 s';
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = whole / 60_000;
  if (minutes < 10) {
    const tenths = Math.round(minutes * 10) / 10;
    if (tenths < 10) return `${Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1)} min`;
  }
  const total = Math.round(minutes);
  if (total < 60) return `${String(total)} min`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatterFor = (zone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const key = `${zone}|${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options });
    formatters.set(key, found);
  }
  return found;
};

/** The calendar day an instant falls on in `zone`, as a sortable key. */
const dayKey = (epochMs: number, zone: string): string =>
  formatterFor(zone, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(epochMs);

export interface ClockStyle {
  /** Show seconds: a window of a few minutes. */
  readonly seconds: boolean;
  /** Show the day: the ferret ran across a midnight. */
  readonly day: boolean;
}

/** `9:58 AM`, `9:58:30 AM`, `Sun 20 Dec, 9:58 AM`. */
export function clockText(epochMs: number, zone: string, style: ClockStyle): string {
  const time = formatterFor(zone, {
    hour: 'numeric',
    minute: '2-digit',
    ...(style.seconds ? { second: '2-digit' } : {}),
  }).format(epochMs);
  if (!style.day) return time;
  const parts = formatterFor(zone, { weekday: 'short', day: 'numeric', month: 'short' }).formatToParts(epochMs);
  const part = (type: string): string => parts.find(entry => entry.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')}, ${time}`;
}

/** How a window's times are written: seconds under ten minutes, the day when the ferret crossed a midnight. */
export function clockStyle(startMs: number, endMs: number, windowMs: number, zone: string): ClockStyle {
  return { seconds: windowMs < 600_000, day: dayKey(startMs, zone) !== dayKey(endMs, zone) };
}
