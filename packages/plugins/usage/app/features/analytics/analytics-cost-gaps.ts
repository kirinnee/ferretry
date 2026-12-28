/**
 * Why a session has no cost, in words a person can act on. The daemon names the evidence gap; this
 * names it for the screen. An unknown reason is shown as itself, never hidden: a new daemon reason must
 * stay readable on an old page.
 */

import { type CostGapAbout, costGapSentence } from '../../../contract/index.ts';

export type AnalyticsCostGaps = Readonly<Record<string, number>>;

export const costGapReason = (reason: string, about?: CostGapAbout): string => costGapSentence(reason, about);

/** "10 without a cost", or nothing when every session stated a cost. The reasons open under it, each a sentence. */
export const unpricedLabel = (gaps: AnalyticsCostGaps | undefined): string | undefined => {
  const count = Object.values(gaps ?? {}).reduce((sum, n) => sum + n, 0);
  return count === 0 ? undefined : `${count} without a cost`;
};

/** "3 at least", or nothing when every cost is exact. The reasons open under it, each a sentence. */
export const floorLabel = (floors: AnalyticsCostGaps | undefined): string | undefined => {
  const count = Object.values(floors ?? {}).reduce((sum, n) => sum + n, 0);
  return count === 0 ? undefined : `${count} at least`;
};

/** Reasons biggest first, so the one that matters most is read first. */
export const costGapEntries = (gaps: AnalyticsCostGaps): readonly (readonly [string, number])[] =>
  Object.entries(gaps).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));

export const sumCostGaps = (all: readonly (AnalyticsCostGaps | undefined)[]): AnalyticsCostGaps | undefined => {
  const merged: Record<string, number> = {};
  for (const gaps of all)
    for (const [reason, n] of Object.entries(gaps ?? {})) merged[reason] = (merged[reason] ?? 0) + n;
  return Object.keys(merged).length === 0 ? undefined : merged;
};
