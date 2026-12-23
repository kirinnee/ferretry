/**
 * ONE PAGE'S READS, WHEN THE DAEMON SAYS SOMETHING MOVED.
 *
 * A page reads when it opens and then reads again: on a SLOW timer while the event feed is connected (the fallback, 60 s: it also
 * keeps the daemon's interest in this page alive), on today's rhythm while it is not, and at once-ish when an event says that
 * something a usage page shows moved. The rules a page cannot get wrong, because they are here once:
 *
 *  - at most ONE read in flight; events that come meanwhile ask for ONE more read after it;
 *  - at most one read per `gap` for events: 2.5 s, 5 s once two event reads in a row found nothing new (the ferret this page shows
 *    is quiet and another one moves), back to 2.5 s when one finds something; and for a page whose reads are not cheap, never
 *    less than 50 times what the last read took (so a 22 ms read comes at most every 2.5 s, a 300 ms one every 15 s);
 *  - a stopped loop (the page is hidden, closed, or shows another ferret) reads nothing, hears nothing, holds no timer.
 */

export const EVENT_GAP_MS = 2_500;
export const QUIET_GAP_MS = 5_000;
/** The fallback read while events arrive. */
export const CONNECTED_FALLBACK_MS = 60_000;
/** The same, for a card (Info › Usage) that is not a page. */
export const LIVE_FALLBACK_MS = CONNECTED_FALLBACK_MS;
/** A read may take at most this part of the time: 1 / 50 = 2 %. */
export const COST_FACTOR = 50;

import { FiguresChanged } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';

export interface LoopClock {
  readonly now: () => number;
  readonly setTimer: (run: () => void, delayMs: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
}

export const realClock: LoopClock = {
  now: () => Date.now(),
  setTimer: (run, delayMs) => setTimeout(run, delayMs),
  clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export interface PacedLoopOptions {
  /** One read. `changed` is false when the page already had this answer (a 304, or the same answer). Rejections are the page's to say. */
  readonly read: (signal: AbortSignal) => Promise<{ readonly changed: boolean }>;
  /** The wait after a read when no event comes: today's rhythm, or the slow fallback while the feed is connected. */
  readonly fallbackMs: () => number;
  /** A page whose reads are not held (no "nothing changed" answer) keeps 50 x what a read took between reads. */
  readonly costly?: boolean;
  readonly clock?: LoopClock;
}

export class PacedLoop {
  readonly #options: PacedLoopOptions;
  readonly #clock: LoopClock;
  #controller: AbortController | undefined;
  #timer: unknown;
  #timerDue = Number.POSITIVE_INFINITY;
  #inFlight = false;
  #pending = false;
  #startedAt = Number.NEGATIVE_INFINITY;
  #lastMs = 0;
  #quiet = 0;
  #byEvent = false;
  #timerByEvent = false;

  constructor(options: PacedLoopOptions) {
    this.#options = options;
    this.#clock = options.clock ?? realClock;
  }

  /** Reads now (or after `afterMs`, for a page whose data is fresh), and keeps reading. */
  start(afterMs = 0): void {
    if (this.#controller !== undefined) return;
    this.#controller = new AbortController();
    if (afterMs > 0) this.#arm(afterMs, false);
    else this.#run(false);
  }

  /** Ends everything: the read in flight is aborted, no timer is left. */
  stop(): void {
    this.#controller?.abort();
    this.#controller = undefined;
    this.#clear();
    this.#pending = false;
  }

  /** An event said something moved. */
  event(): void {
    if (this.#controller === undefined) return;
    if (this.#inFlight) {
      this.#pending = true;
      return;
    }
    const delay = Math.max(0, this.#startedAt + this.#gap() - this.#clock.now());
    // A read already due sooner stays; otherwise the wait is cut to the event's own.
    if (this.#clock.now() + delay < this.#timerDue) this.#arm(delay, true);
  }

  /**
   * The feed went live or dropped: an idle loop that is only waiting on its fallback waits as long as the new rhythm says, counted
   * from its last read (so a dropped feed brings today's rhythm back within it, and a connected one lets a page rest).
   */
  refresh(): void {
    if (this.#controller === undefined || this.#inFlight || this.#timerByEvent || this.#timer === undefined) return;
    this.#arm(Math.max(0, this.#startedAt + this.#options.fallbackMs() - this.#clock.now()), false);
  }

  /** The least wait between two reads that an event asked for. */
  #gap(): number {
    const base = this.#quiet >= 2 ? QUIET_GAP_MS : EVENT_GAP_MS;
    return this.#options.costly === true ? Math.max(base, COST_FACTOR * this.#lastMs) : base;
  }

  #clear(): void {
    if (this.#timer !== undefined) this.#clock.clearTimer(this.#timer);
    this.#timer = undefined;
    this.#timerDue = Number.POSITIVE_INFINITY;
  }

  #arm(delayMs: number, byEvent: boolean): void {
    this.#clear();
    this.#timerDue = this.#clock.now() + delayMs;
    this.#timerByEvent = byEvent;
    this.#timer = this.#clock.setTimer(() => {
      this.#timer = undefined;
      this.#timerDue = Number.POSITIVE_INFINITY;
      this.#run(byEvent);
    }, delayMs);
  }

  #run(byEvent: boolean): void {
    const controller = this.#controller;
    if (controller === undefined || this.#inFlight) return;
    this.#inFlight = true;
    this.#pending = false;
    this.#byEvent = byEvent;
    this.#startedAt = this.#clock.now();
    this.#options
      .read(controller.signal)
      .then(
        outcome => {
          // Only a read an EVENT asked for tells a quiet ferret from a moving one.
          if (this.#byEvent) this.#quiet = outcome.changed ? 0 : this.#quiet + 1;
          else if (outcome.changed) this.#quiet = 0;
        },
        () => undefined,
      )
      .finally(() => {
        this.#lastMs = this.#clock.now() - this.#startedAt;
        this.#inFlight = false;
        if (controller.signal.aborted || this.#controller !== controller) return;
        if (this.#pending) {
          this.#pending = false;
          this.#arm(Math.max(0, this.#startedAt + this.#gap() - this.#clock.now()), true);
        } else this.#arm(this.#options.fallbackMs(), false);
      });
  }
}

/** Whether this client hears the daemon's events right now: the feed is live and the client can listen. */
export const feedConnected = (client: Pick<UsageClient, 'subscribe' | 'feed'>): boolean =>
  client.subscribe !== undefined && client.feed?.isLive() === true;

/**
 * Lets `loop` hear the daemon's "something moved" event and the feed going live or dropping. A client without a feed (a test, the
 * CLI) hears nothing and the loop keeps today's rhythm. Returns what undoes it.
 */
export function listenFor(client: Pick<UsageClient, 'subscribe' | 'feed'>, loop: PacedLoop): () => void {
  const stops: (() => void)[] = [];
  if (client.subscribe !== undefined) stops.push(client.subscribe(FiguresChanged, () => loop.event()));
  if (client.feed !== undefined) stops.push(client.feed.subscribeLive(() => loop.refresh()));
  return () => {
    for (const stop of stops) stop();
  };
}
