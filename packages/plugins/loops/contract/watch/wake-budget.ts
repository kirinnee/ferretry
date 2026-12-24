/**
 * WHAT A WATCH MAY COST (pure). A watch checks and, when a rule hits, wakes ONE ferret: a paid turn. Three facts keep that from
 * running up a bill nobody agreed to, and this file is where each is written down once:
 *
 *  - the SAME thing is said once: while the same reason (code and detail) keeps hitting, the ferret hears it once; again only
 *    after a quiet check in between, or for another reason. A `changed` hit is a new thing each time ({@link isRepeat});
 *  - at most a limit of wakes in any 24 hours ({@link DEFAULT_MAX_WAKES_PER_DAY}, {@link WAKE_DAY_MS}), then the watch stops;
 *  - what the owner reads before he approves ({@link costSentence}): how often it checks, until when, how many wakes a day at
 *    most and, only when a real figure exists, a rough cost. No figure is ever made up.
 *
 * The limit is NOT part of the stored spec: a watch stored before this reads as the default, and its digest is unchanged.
 */
import { epochMs, type Instant } from '@ferretry/std';
import type { Decision } from './decide.ts';
import { CHANGED_DETAIL } from './rules.ts';
import type { WatchSpec } from './spec.ts';

/** Wakes a ferret may get from one watch in 24 hours when nobody said otherwise. */
export const DEFAULT_MAX_WAKES_PER_DAY = 24;
/** The most a person may ask for: a typo cannot become "wake me without end". */
export const MAX_WAKES_PER_DAY_LIMIT = 1000;
/** How long a new watch that names no end runs. */
export const DEFAULT_WATCH_DAYS = 7;
/** The window the daily limit counts over. */
export const WAKE_DAY_MS = 24 * 60 * 60 * 1000;

/** The Log's mark on a hit that was not said again. */
export const REPEAT_MARK = ' (already reported)';

/** What a reason is, for "the same thing again": `<code>: <detail>`, cut so the mark always fits the Log's 300 characters. */
export const reasonKey = (decision: Pick<Decision, 'reason'>): string =>
  `${decision.reason.code}: ${decision.reason.detail}`.slice(0, 250);

/**
 * Whether this decision only says again what was last reported: it wakes, it is not a `changed` hit (a change is a new thing every
 * time) and its key is the one already reported. `reported` is `undefined` after a quiet check, so the next hit is new.
 */
export const isRepeat = (decision: Decision, reported: string | undefined): boolean =>
  decision.outcome === 'wake' && decision.reason.detail !== CHANGED_DETAIL && reported === reasonKey(decision);

const pluralOf = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** `5 minutes`, `1 hour`, `30 seconds`, `2 days`: the interval in the largest whole unit. */
export const everyPhrase = (everySec: number): string => {
  const units: readonly (readonly [number, string, string])[] = [
    [86400, 'day', 'days'],
    [3600, 'hour', 'hours'],
    [60, 'minute', 'minutes'],
  ];
  for (const [size, one, many] of units)
    if (everySec % size === 0) return `${String(everySec / size)} ${pluralOf(everySec / size, one, many)}`;
  return `${String(everySec)} seconds`;
};

/** `30 Dec`, in Pacific time (the owner's zone). */
export const endDay = (at: Instant): string => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', day: 'numeric', month: 'short' })
    .formatToParts(epochMs(at))
    .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
  return `${parts.day ?? ''} ${parts.month ?? ''}`;
};

/**
 * The sentence the approval shows before the click, and `fy watch show` prints:
 * "Checks every 5 minutes until 30 Dec. Wakes aniya at most 24 times a day; cost per wake: about $0.40."
 * `costPerWakeUsd` is a REAL figure (what a turn of that ferret's model cost lately) or `undefined`: then it says "not known".
 */
export const costSentence = (
  spec: Pick<WatchSpec, 'everySec' | 'window'>,
  woken: string,
  limit: number,
  costPerWakeUsd: number | undefined,
): string => {
  const until = spec.window === 'forever' ? 'until stopped' : `until ${endDay(spec.window.until)}`;
  const cost =
    costPerWakeUsd === undefined || !Number.isFinite(costPerWakeUsd) || costPerWakeUsd < 0
      ? 'cost per wake: not known'
      : `cost per wake: about $${costPerWakeUsd.toFixed(2)}`;
  return `Checks every ${everyPhrase(spec.everySec)} ${until}. Wakes ${woken} at most ${String(limit)} ${pluralOf(limit, 'time', 'times')} a day; ${cost}.`;
};

/**
 * The wakes still counted, given the times of the wakes reserved. A stamp in the FUTURE (the clock went back) counts as used; only a
 * stamp older than 24 hours is free. A clock that jumps FORWARD frees its stamps at once: that is accepted, and named here.
 */
export const wakesInDay = (stamps: readonly Counted[], nowMs: number): number =>
  stamps.filter(stamp => stamp.pending === true || stamp.at > nowMs - WAKE_DAY_MS).length;

/** What a reservation shows to the count: when it was made and whether its delivery is still unsettled (then it counts however old). */
export interface Counted {
  readonly at: number;
  readonly pending?: true | undefined;
}

/** Whether the limit is used up: one more wake would be past it. */
export const budgetUsed = (limit: number, sentInDay: number): boolean => sentInDay >= limit;

/** The first moment one more wake is allowed again (epoch ms), given the counted times and the limit; `undefined` while the limit is not used up. */
export const freeAgainAt = (stamps: readonly Counted[], limit: number, nowMs: number): number | undefined => {
  const counted = stamps.filter(stamp => stamp.pending === true || stamp.at > nowMs - WAKE_DAY_MS);
  if (counted.length < limit) return undefined;
  // An unsettled delivery frees nothing until it settles: only the settled ones age out.
  const aging = counted
    .filter(stamp => stamp.pending !== true)
    .map(stamp => stamp.at)
    .sort((x, y) => x - y);
  const oldest = aging[counted.length - limit];
  return oldest === undefined ? undefined : oldest + WAKE_DAY_MS;
};
