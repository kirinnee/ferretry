/**
 * WHICH KINDS OF TIME ARE LEFT OUT of "Where it went" and of the sentence over the page. One small pure model, so every picture of
 * the same ferret (the shares, the headline, the timeline's dimming and, next, the flame chart) reads the SAME set.
 *
 * At the start idle time and "Nothing recorded" are left out: a ferret that sat idle overnight would otherwise be 93% idle and
 * every other share would be a sliver. Shares are then of what is counted, and one line says what was not counted, with a way back.
 */
import type { TimeAnalysis, TimeKind } from '../../../contract/index.ts';
import { formatDuration } from './format.ts';

export type LeftOut = ReadonlySet<TimeKind>;

/** What a page starts with: the two kinds that are not work. */
export const START_LEFT_OUT: LeftOut = new Set<TimeKind>(['idle', 'none']);

/** Nothing left out: every kind counted. */
export const NOTHING_LEFT_OUT: LeftOut = new Set<TimeKind>();

/** One kind put back, or left out. The same set comes back when nothing changes. */
export function withKindLeftOut(leftOut: LeftOut, kind: TimeKind, out: boolean): LeftOut {
  if (leftOut.has(kind) === out) return leftOut;
  const next = new Set(leftOut);
  if (out) next.add(kind);
  else next.delete(kind);
  return next;
}

/** The kind's name inside a sentence ("Not counted: idle 43 h, nothing recorded 1 h 10 min."). */
export const KIND_IN_SENTENCE: Readonly<Record<TimeKind, string>> = {
  model: 'model thinking',
  build: 'builds and tests',
  ci: 'waiting for CI',
  sleep: 'waiting in a sleep',
  command: 'other commands and tools',
  ferret: 'waiting for another ferret',
  you: 'waiting for you',
  idle: 'idle',
  none: 'nothing recorded',
};

/** Milliseconds of each kind in `analysis` (waiting and working together). */
export function kindTotals(analysis: Pick<TimeAnalysis, 'totals'>): ReadonlyMap<TimeKind, number> {
  const totals = new Map<TimeKind, number>();
  for (const total of analysis.totals) totals.set(total.kind, (totals.get(total.kind) ?? 0) + total.ms);
  return totals;
}

/** The time that is counted: the whole, less every kind that is left out. */
export function countedMs(analysis: Pick<TimeAnalysis, 'totals'>, leftOut: LeftOut): number {
  let counted = 0;
  for (const [kind, ms] of kindTotals(analysis)) if (!leftOut.has(kind)) counted += ms;
  return counted;
}

export interface NotCounted {
  readonly kind: TimeKind;
  readonly ms: number;
}

/** The kinds that are left out AND have time in this ferret, largest first: a kind with none says nothing. */
export function notCounted(analysis: Pick<TimeAnalysis, 'totals'>, leftOut: LeftOut): readonly NotCounted[] {
  return [...kindTotals(analysis)]
    .filter(([kind, ms]) => leftOut.has(kind) && ms > 0)
    .map(([kind, ms]) => ({ kind, ms }))
    .sort((a, b) => b.ms - a.ms);
}

/** "Not counted: idle 43 h 13 min, nothing recorded 1 h 10 min." — or nothing to say when nothing was left out. */
export function notCountedLine(analysis: Pick<TimeAnalysis, 'totals'>, leftOut: LeftOut): string | undefined {
  const left = notCounted(analysis, leftOut);
  if (left.length === 0) return undefined;
  return `Not counted: ${left.map(each => `${KIND_IN_SENTENCE[each.kind]} ${formatDuration(each.ms)}`).join(', ')}.`;
}
