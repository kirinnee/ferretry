import type { FerretFold } from './fold-state.ts';
import { windowFloor } from './fold-state.ts';

/** The rolling windows, shortest first. A window is "the last N" counted back from now, rounded out to whole 15-minute buckets. */
const ROLLING_WINDOWS = [
  { key: '1h', ms: 60 * 60_000 },
  { key: '24h', ms: 24 * 60 * 60_000 },
  { key: '7d', ms: 7 * 24 * 60 * 60_000 },
] as const;
export type RollingKey = (typeof ROLLING_WINDOWS)[number]['key'];

/**
 * The windows whose figure lost calls to the cell cap: a window reaches back to `windowFloor(now, span)`, and the cap dropped
 * the cells of every bucket up to `evictedThrough`, so a window whose edge is at or before it is a floor (the shorter ones,
 * whose cells are all newer, are whole).
 */
export const floorWindows = (evictedThrough: number | undefined, nowMs: number): readonly RollingKey[] =>
  evictedThrough === undefined
    ? []
    : ROLLING_WINDOWS.filter(({ ms }) => evictedThrough >= windowFloor(nowMs, ms)).map(({ key }) => key);

/** What the calls of one model cost inside a window: priced micros, how many calls ran, and how many of them had no price. */
export interface Rolled {
  usdMicros: number;
  calls: number;
  unpricedCalls: number;
}

/** One cell of a fold's windows, its key taken apart: `<bucket start ms>|<login>|<model>` (a login holds no bar). */
export function cellOf(key: string): { bucket: number; login: string; model: string } {
  const first = key.indexOf('|');
  const second = key.indexOf('|', first + 1);
  return { bucket: Number(key.slice(0, first)), login: key.slice(first + 1, second), model: key.slice(second + 1) };
}

/** Sums the cells in each rolling window under whatever `by` names (the model, or the login the call ran on). */
function roll(
  windows: FerretFold['windows'],
  nowMs: number,
  by: (cell: { login: string; model: string }) => string,
): Record<RollingKey, ReadonlyMap<string, Rolled>> {
  const out: Record<RollingKey, Map<string, Rolled>> = { '1h': new Map(), '24h': new Map(), '7d': new Map() };
  for (const [key, cell] of Object.entries(windows)) {
    const parts = cellOf(key);
    const name = by(parts);
    for (const { key: window, ms } of ROLLING_WINDOWS) {
      if (parts.bucket < windowFloor(nowMs, ms) || parts.bucket > nowMs) continue;
      const total = out[window].get(name) ?? { usdMicros: 0, calls: 0, unpricedCalls: 0 };
      total.usdMicros += cell.micros;
      total.calls += cell.calls;
      total.unpricedCalls += cell.unpricedCalls;
      out[window].set(name, total);
    }
  }
  return out;
}

/**
 * Sums a fold's cost cells into each rolling window, by model. A cell is in a window when its 15-minute bucket starts at or
 * after the bucket that holds the window's start (`windowFloor`, the rule the fold prunes with), so the edge is rounded OUT by
 * up to one bucket (never in). Pure.
 */
export const rollWindows = (
  windows: FerretFold['windows'],
  nowMs: number,
): Record<RollingKey, ReadonlyMap<string, Rolled>> => roll(windows, nowMs, cell => cell.model);

/** The same windows by the login each call ran on (`''`: the history could not be read, so it is not guessed). */
export const rollByLogin = (
  windows: FerretFold['windows'],
  nowMs: number,
): Record<RollingKey, ReadonlyMap<string, Rolled>> => roll(windows, nowMs, cell => cell.login);
