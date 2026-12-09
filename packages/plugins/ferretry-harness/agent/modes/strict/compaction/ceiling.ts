// Ported from anomalyco/opencode@36ba068fa066832bbbd360480558bbfedcbaf25f:packages/core/src/session/compaction.ts:1225-1260 (`calculateCeiling`, `inputWindow`), 124-140 (constants) — MIT, Copyright (c) 2025 opencode. Changes: `compactAt` (Ferretry's own per-ferret trigger) is the optional override; the ceiling never exceeds the computed one.

/** The least of the window kept free for the last reply and for the summary itself. */
export const RESERVE_MIN = 16_000;
/** Share of the window kept free before automatic compaction. */
const RESERVE_SHARE = 0.15;
/** A common window size, assumed for the compaction request when the model's window is unknown. */
export const UNKNOWN_WINDOW = 200_000;
/** After each "too long" rejection, the next attempt aims at this share of the first rejected request's size. */
export const SHRINK_STEPS: readonly number[] = [0.85, 0.7, 0.5, 0.35];

export interface WindowLimit {
  readonly context: number;
  readonly input?: number;
}

/**
 * The largest prompt the model takes, or 0 when unknown. An unknown input limit falls back to the context window,
 * and an input limit above the context window cannot be used in full.
 */
export const inputWindow = (limit: WindowLimit): number =>
  limit.input && limit.context ? Math.min(limit.input, limit.context) : limit.input || limit.context;

/**
 * The prompt size at which automatic compaction starts: the window minus the larger of `RESERVE_SHARE` of it and
 * `RESERVE_MIN` (a window under twice `RESERVE_MIN` keeps only the share). An unknown window never triggers
 * (infinite). `compactAt` — a token count from the ferret's launch — lowers the ceiling to that size; a value that
 * would raise it above the computed one is ignored, because the harness still compacts at its own trigger first.
 */
export const calculateCeiling = (limit: WindowLimit, compactAt?: number): number => {
  const window = inputWindow(limit);
  if (window <= 0) return Number.POSITIVE_INFINITY;
  const computed = window - Math.max(Math.floor(window * RESERVE_SHARE), window >= 2 * RESERVE_MIN ? RESERVE_MIN : 0);
  if (compactAt !== undefined && Number.isFinite(compactAt) && compactAt > 0)
    return Math.min(computed, Math.floor(compactAt));
  return computed;
};

/** The size a compaction request aims at: the ceiling, or the ceiling of an assumed `UNKNOWN_WINDOW` window. */
export const compactionBudget = (limit: WindowLimit, compactAt?: number): number => {
  const ceiling = calculateCeiling(limit, compactAt);
  if (Number.isFinite(ceiling)) return ceiling;
  return calculateCeiling({ context: UNKNOWN_WINDOW }, compactAt);
};
