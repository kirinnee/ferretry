/**
 * THE INSIGHTS PAGE READS ITSELF AGAIN while it is looked at, and this is the pure part of that: when, what replaces what, and what
 * the page says about it. The numbers on screen are never cleared to make room for new ones: a new read REPLACES them, as a whole,
 * only when every machine has answered; a read that fails leaves them and says since when.
 */
import { clockText } from '../time/format.ts';
import type { MachineOutcome } from './analytics-fanout.ts';
import { analyticsRangeDays } from './analytics-overview.ts';
import type { MachineWindowRead } from './analytics-overview-load.ts';

/**
 * How often a page that shows today is read again. Measured on 500 sessions (docs/insights-refresh.md, and the perf test next to
 * it): one whole read of 30 days was 583 KB over 32 requests, over the 300 KB line, so this is the longer 60 s rather than 30 s.
 */
export const OVERVIEW_REFRESH_MS = 60_000;

export type MachineReads = readonly MachineOutcome<MachineWindowRead>[];

/** What is on screen: the days the reads are for, every machine's outcome, when they were all in and since when they are old. */
export interface Loaded {
  readonly days: readonly string[];
  readonly reads: MachineReads;
  /** When the last complete read finished (epoch ms); `undefined` while the first one is still arriving. */
  readonly at: number | undefined;
  /** Set when a later read failed: the time of the read the numbers come from. */
  readonly staleSince: number | undefined;
}

export const EMPTY_LOADED: Loaded = { days: [], reads: [], at: undefined, staleSince: undefined };

/** Does the period end today? A past period never changes, so it is not read again. */
export const periodIncludesToday = (days: readonly string[], now: Date, timeZone?: string): boolean => {
  const [today] = analyticsRangeDays(1, now, timeZone);
  return today !== undefined && days.includes(today);
};

/**
 * What a finished refresh does to what is on screen: every machine answered, so the new read replaces the old whole; otherwise
 * the old numbers stay and the page says since when they are old.
 */
export function applyRefresh(previous: Loaded, days: readonly string[], outcomes: MachineReads, at: number): Loaded {
  if (previous.at === undefined) return previous;
  if (outcomes.every(outcome => outcome.status === 'answered'))
    return { days, reads: outcomes, at, staleSince: undefined };
  return { ...previous, staleSince: previous.staleSince ?? previous.at };
}

/** How long until the next read: what is left of the period since the last complete one, never negative. */
export const refreshDelay = (at: number | undefined, nowMs: number, every: number = OVERVIEW_REFRESH_MS): number =>
  at === undefined ? every : Math.max(0, every - (nowMs - at));

/** The quiet line under the status: "Updated 11:42", or, when a later read failed, since when the numbers are old. */
export function updatedWords(loaded: Pick<Loaded, 'at' | 'staleSince'>, zone: string): string | undefined {
  if (loaded.at === undefined) return undefined;
  const clock = (ms: number): string => clockText(ms, zone, { seconds: false, day: false });
  return loaded.staleSince === undefined
    ? `Updated ${clock(loaded.at)}`
    : `Not updated since ${clock(loaded.staleSince)}: the last read failed, so these are the numbers from then.`;
}
