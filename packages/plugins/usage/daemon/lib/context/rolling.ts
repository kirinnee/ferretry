import { type FerretFold, WINDOW_BUCKET_MS } from './fold-state.ts';

/** The rolling windows, shortest first. A window is "the last N" counted back from now, rounded out to whole 15-minute buckets. */
export const ROLLING_WINDOWS = [
  { key: '1h', ms: 60 * 60_000 },
  { key: '24h', ms: 24 * 60 * 60_000 },
  { key: '7d', ms: 7 * 24 * 60 * 60_000 },
] as const;
export type RollingKey = (typeof ROLLING_WINDOWS)[number]['key'];

/** What the calls of one model cost inside a window: priced micros, how many calls ran, and how many of them had no price. */
export interface Rolled {
  usdMicros: number;
  calls: number;
  unpricedCalls: number;
}

/**
 * Sums a fold's cost cells into each rolling window, by model. A cell is in a window when its 15-minute bucket starts at or
 * after the bucket that holds the window's start, so the edge is rounded OUT by up to one bucket (never in). Pure.
 */
export function rollWindows(
  windows: FerretFold['windows'],
  nowMs: number,
): Record<RollingKey, ReadonlyMap<string, Rolled>> {
  const out: Record<RollingKey, Map<string, Rolled>> = { '1h': new Map(), '24h': new Map(), '7d': new Map() };
  for (const [key, cell] of Object.entries(windows)) {
    const split = key.indexOf('|');
    const bucket = Number(key.slice(0, split));
    const model = key.slice(split + 1);
    for (const { key: name, ms } of ROLLING_WINDOWS) {
      if (bucket < Math.floor((nowMs - ms) / WINDOW_BUCKET_MS) * WINDOW_BUCKET_MS || bucket > nowMs) continue;
      const total = out[name].get(model) ?? { usdMicros: 0, calls: 0, unpricedCalls: 0 };
      total.usdMicros += cell.micros;
      total.calls += cell.calls;
      total.unpricedCalls += cell.unpricedCalls;
      out[name].set(model, total);
    }
  }
  return out;
}
