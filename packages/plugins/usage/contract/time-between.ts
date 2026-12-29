/**
 * WHAT ONE FERRET DID BETWEEN TWO TIMES (`UsageApi.timeBetween`): the read for a plugin that adds up several ferrets on one clock, such as
 * the ferrets of one task. It is no second measurement: the spans are Time's own fold and the money and tokens are Context's own turns,
 * from the caches those pages share, so a figure here is the figure there.
 *
 * NOTHING MISSING IS GUESSED. A price nobody knows is `null`, a transcript nobody could read is `unreadable`, and what a limit cut is
 * `partial` with its sentence. Times are milliseconds since the epoch. Numbers and fixed words only: no command, message text or path.
 *
 * A daemon-side read, no route: the caller has already checked who asks.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { TimeKind } from './time.ts';

export interface BetweenWindow {
  readonly from: number;
  readonly to: number;
}

export interface TimeBetweenRequest {
  readonly ferret: FerretId;
  /** Apart from each other, oldest first. */
  readonly windows: readonly BetweenWindow[];
}

/** One stretch of the ferret's own timeline, cut to the window it fell in. Every millisecond is in one stretch at most. */
export interface BetweenSpan {
  readonly kind: TimeKind;
  readonly from: number;
  readonly to: number;
}

/** What some of its requests used. `usdMicros` is `null` when none of them has a price, and a floor while `why` is there. */
export interface BetweenSpend {
  readonly usdMicros: number | null;
  readonly why?: string;
  /** Input that was new, and input read again from the cache. */
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
}

/** One turn that BEGAN in a window: a turn is never split between two. */
export interface BetweenTurn extends BetweenSpend {
  readonly at: number;
}

export interface TimeBetween {
  readonly ferret: FerretId;
  readonly status: 'read' | 'partial' | 'unreadable';
  readonly note?: string;
  readonly spans: readonly BetweenSpan[];
  readonly turns: readonly BetweenTurn[];
  /**
   * The turns so old that they are only kept as one sum (Context keeps the newest 300 one by one), and the stretch they lie in. It is of the
   * ferret's whole life, not of the windows: the caller says whether the stretch is inside one.
   */
  readonly older?: BetweenSpend & BetweenWindow;
  /** The price is of only a part of what was read, and why (a floor, or not known). */
  readonly costWhy?: string;
}

/** The most ferrets one {@link TimeBetweenRequest} list may name; the rest are not read and the caller says so. */
export const TIME_BETWEEN_LIMIT = 40;

/** The helpers asked for: those started from `from` and before `to` (epoch ms), at most `limit`. */
export interface HelpersWindow extends BetweenWindow {
  readonly limit: number;
}

/** A helper as the index of ended ferrets and the live list know it: who started it. */
export interface HelperRow {
  readonly ferret: FerretId;
  readonly parent: FerretId;
}

export interface HelpersRead {
  readonly helpers: readonly HelperRow[];
  /** The limit left some out. */
  readonly cut: boolean;
}
