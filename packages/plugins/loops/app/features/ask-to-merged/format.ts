/** How this section spells a length of time and a time of day. Times are in the reader's own zone, as Time's are. */

/** `40 s`, `8.6 min`, `37 min`, `1 h 37 min`, `1 day 4 h`. Never `60 s` or `1 h 60 min`. */
export function durationText(ms: number): string {
  const whole = Math.max(0, Math.round(ms));
  const seconds = Math.round(whole / 1_000);
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = whole / 60_000;
  if (minutes < 10) {
    const tenths = Math.round(minutes * 10) / 10;
    if (tenths < 10) return `${Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1)} min`;
  }
  const total = Math.round(minutes);
  if (total < 60) return `${String(total)} min`;
  const hours = Math.floor(total / 60);
  if (hours < 24) return total % 60 === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(total % 60)} min`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return `${String(days)} ${days === 1 ? 'day' : 'days'}${rest === 0 ? '' : ` ${String(rest)} h`}`;
}

/** `9:58 AM`, or `Sun 20 Dec, 9:58 AM` when `day` (the task crossed a midnight). */
export function clockText(epochMs: number, day: boolean): string {
  const time = new Date(epochMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return day
    ? `${new Date(epochMs).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`
    : time;
}

/** Percentages of `values` in whole numbers that add up to exactly 100 (largest remainder). */
export function sharesOf(values: readonly number[]): readonly number[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => 0);
  const exact = values.map(value => (value / total) * 100);
  const floors = exact.map(Math.floor);
  let left = 100 - floors.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest);
  for (const { index } of order) {
    if (left <= 0) break;
    floors[index] = (floors[index] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}
