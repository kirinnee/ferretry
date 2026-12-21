/**
 * HOW THE CONTEXT VIEW SPELLS A NUMBER. Pure and total. An estimated figure is always written with a leading `~`
 * ({@link estimate}); a measured one never is, so the mark means something.
 */

/** `912`, `9.1k`, `67.3k`, `168k`, `1.75M`, `20.3M`: three or four figures wide, whatever the size. */
export function tokensText(tokens: number): string {
  if (tokens < 1_000) return String(Math.round(tokens));
  if (tokens < 100_000) return `${(tokens / 1_000).toFixed(1)}k`;
  if (tokens < 1_000_000) return `${String(Math.round(tokens / 1_000))}k`;
  return `${(tokens / 1_000_000).toFixed(tokens < 10_000_000 ? 2 : 1)}M`;
}

/** An estimated size: the figure with a `~` before it. */
export const estimate = (tokens: number): string => `~${tokensText(tokens)}`;

/** USD micros as dollars: cents above a cent, three places below it (`$0.004`). */
export function usdText(micros: number): string {
  const dollars = micros / 1_000_000;
  if (micros > 0 && dollars < 0.01) return `$${dollars.toFixed(3)}`;
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** A share, as a whole percent (`91%`). */
export const percentText = (percent: number): string => `${String(Math.round(percent))}%`;

/** `<1s`, `45s`, `4m 10s`, `3h 12m`. */
export function durationText(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  if (seconds < 1) return '<1s';
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
}

/** `0:12`, `1:05`: the time since the scope began, hours and minutes. */
export function clockText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return `${String(Math.floor(minutes / 60))}:${String(minutes % 60).padStart(2, '0')}`;
}

/** `just now`, `2m ago`, `3h ago`, `2d ago`. */
export function agoText(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${String(minutes)}m ago`;
  if (minutes < 1_440) return `${String(Math.floor(minutes / 60))}h ago`;
  return `${String(Math.floor(minutes / 1_440))}d ago`;
}

/** The words for a cache-miss reason, as a short tag. */
export const MISS_WORDS = {
  'first-call': 'first call (write)',
  'model-switch': 'model switch',
  compaction: 'compaction',
  'ttl-gap': 'TTL gap',
  'settings-change': 'settings changed',
  unknown: 'unknown',
} as const;

/** The ticks of a y axis from 0 to at least `max`: a 1, 2, 2.5 or 5 step, never fewer than two. */
export function axisTicks(max: number, count = 4): readonly number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / (count - 1);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * magnitude).find(candidate => candidate >= rough) ?? magnitude;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => Number((index * step).toPrecision(12)));
}
