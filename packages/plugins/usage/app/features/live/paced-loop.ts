/**
 * ONE PAGE'S READS, WHEN THE DAEMON SAYS SOMETHING MOVED.
 *
 * A page reads when it opens and then reads again: on a SLOW timer while the event feed is connected (the fallback, 60 s: it also
 * keeps the daemon's interest in this page alive), on today's rhythm while it is not, and at once-ish when an event says that
 * something a usage page shows moved. The rules a page cannot get wrong, because they are here once, and a page is made to say
 * the rest: every read answers `changed`, `failed` AND `partial` (all three required, so none can be forgotten), and the loop
 * watches the page's visibility itself, so no page can forget that either.
 *
 *  - at most ONE read in flight; events that come meanwhile ask for ONE more read after it;
 *  - at most one read per `gap` after the START of the last read: 2.5 s, 5 s once two event reads in a row found nothing new (the
 *    ferret this page shows is quiet and another one moves), back to 2.5 s when one finds something; and for a page whose reads
 *    are not cheap, never less than 50 times what the last read took (capped at 60 s, a prompt is not reading time);
 *  - a read that failed, was busy or came back partial is asked again in 5 s, feed or no feed;
 *  - `confirmUnchanged` (a page that shows a running ferret): an event read that found NOTHING new is followed by ONE more read a
 *    gap later. The daemon looks at a ferret's file about once a second and re-reads one ferret at most every 2.5 s, so the first
 *    read after an event can come before the daemon has re-read it and bring the old number. One confirm per event, never a timer;
 *  - the feed coming back reads once, by the same gap, so a feed that flaps cannot make a read each time;
 *  - a hidden page (or a stopped loop: closed, or showing another ferret) reads nothing, hears nothing, holds no timer, and when it
 *    is seen again reads once.
 */
import { FiguresChanged } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';

export const EVENT_GAP_MS = 2_500;
export const QUIET_GAP_MS = 5_000;
/** The fallback read while events arrive. */
export const CONNECTED_FALLBACK_MS = 60_000;
/** A read may take at most this part of the time: 1 / 50 = 2 %. */
export const COST_FACTOR = 50;
/** Whatever a read took, the wait for the next one never passes this: a page is never frozen by one slow read (or a prompt). */
export const MAX_SPACING_MS = 60_000;
/** The confirm read after an event read that found nothing new comes this long after that read STARTED (the daemon re-reads in 2.5 s). */
const CONFIRM_AFTER_MS = 3_000;
/** After a read that failed, was busy or came back partial the page asks again at today's pace, feed or no feed. */
export const FAILED_RETRY_MS = 5_000;

/**
 * HOW LONG A PAGE WAITS WHEN NO EVENT COMES. Events only make a page FASTER, never slower than today: while the answer says a
 * ferret on the page runs, the wait is today's (`runningMs`), feed or no feed, because a long command writes no line and so no
 * event; the slow minute is only for a page where nothing runs and the feed is connected; with no feed it is today's idle wait.
 */
export const restingWait = (page: {
  readonly running: boolean;
  readonly connected: boolean;
  readonly runningMs: number;
  readonly idleMs: number;
}): number => (page.running ? page.runningMs : page.connected ? CONNECTED_FALLBACK_MS : page.idleMs);

export interface LoopClock {
  readonly now: () => number;
  readonly setTimer: (run: () => void, delayMs: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
}

export const realClock: LoopClock = {
  // The monotonic clock, never the wall clock: a clock that is set back or forward must not stretch or shorten any distance.
  now: () => performance.now(),
  setTimer: (run, delayMs) => setTimeout(run, delayMs),
  clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** Whether the page can be seen, and when that changes. The default is the document's own. */
export interface Visibility {
  readonly hidden: () => boolean;
  /** Told whenever the page is hidden or shown. Returns what undoes it. */
  readonly onChange: (listener: () => void) => () => void;
}

const documentVisibility: Visibility = {
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  onChange: listener => {
    if (typeof document === 'undefined') return () => undefined;
    document.addEventListener('visibilitychange', listener);
    return () => document.removeEventListener('visibilitychange', listener);
  },
};

/** What one read says of itself. A page names all three: none is optional. */
interface ReadOutcome {
  /** False when the page already had this answer (a 304, or the same answer). */
  readonly changed: boolean;
  /** The read failed or the daemon was busy: asked again in 5 s whatever the feed does. */
  readonly failed: boolean;
  /** The answer is partial (the daemon cut its work short): asked again in 5 s, like a failure. */
  readonly partial: boolean;
  /** What the daemon says the read cost (ms). Absent: the time the read took, which counts a wait for an unlock too, so it is capped. */
  readonly costMs?: number;
}

/** The three ways a read ends, so a page writes one word and not a record. */
export const readOk = (changed: boolean, partial: boolean): ReadOutcome => ({ changed, failed: false, partial });
export const readFailed: ReadOutcome = { changed: true, failed: true, partial: false };

interface PacedLoopOptions {
  /** One read. Rejections count as failed. */
  readonly read: (signal: AbortSignal) => Promise<ReadOutcome>;
  /** The wait after a read when no event comes: today's rhythm, or the slow fallback while the feed is connected. `undefined`: no timer at all (a loop that only follows events). */
  readonly fallbackMs: () => number | undefined;
  /** A page whose reads are not held (no "nothing changed" answer) keeps 50 x what a read took between reads. */
  readonly costly?: boolean;
  /** An event read that found nothing new is followed by one more read {@link CONFIRM_AFTER_MS} later (see the head of this file). */
  readonly confirmUnchanged?: boolean;
  /** The least wait between two reads of this loop, whatever the events say (a heavy-ish read the owner may pay for through a tunnel). */
  readonly minGapMs?: number;
  readonly clock?: LoopClock;
  readonly visibility?: Visibility;
}

export class PacedLoop {
  readonly #options: PacedLoopOptions;
  readonly #clock: LoopClock;
  readonly #visibility: Visibility;
  #controller: AbortController | undefined;
  #stopSeeing: (() => void) | undefined;
  #timer: unknown;
  #timerDue = Number.POSITIVE_INFINITY;
  #inFlight = false;
  #pending = false;
  #startedAt = Number.NEGATIVE_INFINITY;
  #lastMs = 0;
  #quiet = 0;
  #retry = false;
  #reported: number | undefined;
  #byEvent = false;
  #timerByEvent = false;
  #timerConfirm = false;
  #confirmRun = false;
  #wantConfirm = false;

  constructor(options: PacedLoopOptions) {
    this.#options = options;
    this.#clock = options.clock ?? realClock;
    this.#visibility = options.visibility ?? documentVisibility;
  }

  /** Reads now (or after `afterMs`, for a page whose data is fresh), and keeps reading. A hidden page reads when it is seen. */
  start(afterMs = 0): void {
    if (this.#controller !== undefined) return;
    this.#controller = new AbortController();
    this.#stopSeeing = this.#visibility.onChange(() => this.#seen());
    if (this.#visibility.hidden()) return;
    if (afterMs > 0) this.#arm(afterMs, false);
    else this.#run(false);
  }

  /** Hears events and reads nothing until one comes (and no timer): for a line another loop already reads on its own rhythm. */
  listen(): void {
    if (this.#controller !== undefined) return;
    this.#controller = new AbortController();
    this.#stopSeeing = this.#visibility.onChange(() => this.#seen());
  }

  /** Ends everything: the read in flight is aborted, no timer is left. */
  stop(): void {
    this.#stopSeeing?.();
    this.#stopSeeing = undefined;
    this.#controller?.abort();
    this.#controller = undefined;
    this.#clear();
    this.#pending = false;
  }

  /** An event said something moved. */
  event(): void {
    if (this.#controller === undefined || this.#visibility.hidden()) return;
    if (this.#inFlight) {
      this.#pending = true;
      return;
    }
    const delay = Math.max(0, this.#startedAt + this.#gap() - this.#clock.now());
    // A read already due sooner stays; otherwise the wait is cut to the event's own.
    // A confirm read waiting for its time is replaced by an event's own read, which is the better one.
    if (this.#clock.now() + delay < this.#timerDue || this.#timerConfirm) this.#arm(delay, true);
  }

  /** The event feed is back: one read, by the same gap as any event (a feed that flaps one second in two cannot read each time). */
  resume(): void {
    this.event();
  }

  /**
   * The feed went live or dropped: an idle loop that is only waiting on its fallback waits as long as the new rhythm says, counted
   * from its last read (so a dropped feed brings today's rhythm back within it, and a connected one lets a page rest).
   */
  refresh(): void {
    if (this.#controller === undefined || this.#inFlight || this.#timerByEvent || this.#timer === undefined) return;
    const wait = this.#options.fallbackMs();
    if (wait !== undefined) this.#arm(Math.max(0, this.#startedAt + wait - this.#clock.now()), false);
  }

  /** The page was hidden or shown. Hidden: no read, no timer. Shown: one read, by the gap. */
  #seen(): void {
    if (this.#controller === undefined) return;
    if (this.#visibility.hidden()) {
      this.#clear();
      this.#pending = false;
      return;
    }
    if (this.#inFlight) {
      this.#pending = true;
      return;
    }
    const delay = Math.max(0, this.#startedAt + this.#gap() - this.#clock.now());
    this.#arm(delay, true);
  }

  /** The least wait between two reads that an event asked for. */
  #gap(): number {
    const base = this.#quiet >= 2 ? QUIET_GAP_MS : EVENT_GAP_MS;
    const byCost =
      this.#options.costly === true ? Math.min(MAX_SPACING_MS, Math.max(base, COST_FACTOR * this.#lastMs)) : base;
    return Math.max(byCost, this.#options.minGapMs ?? 0);
  }

  #clear(): void {
    if (this.#timer !== undefined) this.#clock.clearTimer(this.#timer);
    this.#timer = undefined;
    this.#timerDue = Number.POSITIVE_INFINITY;
    this.#timerConfirm = false;
  }

  #arm(delayMs: number, byEvent: boolean, confirm = false): void {
    this.#clear();
    this.#timerDue = this.#clock.now() + delayMs;
    this.#timerByEvent = byEvent;
    this.#timerConfirm = confirm;
    this.#timer = this.#clock.setTimer(() => {
      this.#timer = undefined;
      this.#timerDue = Number.POSITIVE_INFINITY;
      this.#timerConfirm = false;
      if (this.#visibility.hidden()) return;
      this.#run(byEvent, confirm);
    }, delayMs);
  }

  #run(byEvent: boolean, confirm = false): void {
    const controller = this.#controller;
    if (controller === undefined || this.#inFlight) return;
    this.#inFlight = true;
    this.#pending = false;
    this.#byEvent = byEvent;
    this.#confirmRun = confirm;
    this.#wantConfirm = false;
    this.#startedAt = this.#clock.now();
    this.#options
      .read(controller.signal)
      .then(
        outcome => {
          this.#retry = outcome.failed || outcome.partial;
          if (outcome.costMs !== undefined) this.#reported = outcome.costMs;
          // Only a read an EVENT asked for tells a quiet ferret from a moving one.
          if (this.#byEvent) this.#quiet = outcome.changed ? 0 : this.#quiet + 1;
          else if (outcome.changed) this.#quiet = 0;
          // An event read that found nothing new may have come before the daemon re-read the file: ask once more. A confirm read
          // that finds nothing ends it.
          this.#wantConfirm =
            this.#options.confirmUnchanged === true &&
            this.#byEvent &&
            !this.#confirmRun &&
            !outcome.changed &&
            !outcome.failed &&
            !outcome.partial;
        },
        () => {
          this.#retry = true;
        },
      )
      .finally(() => {
        // A failed read says nothing about what a read costs (it may be a wait for a prompt); the daemon's own figure, when the
        // answer carries one, beats the clock.
        if (!this.#retry) this.#lastMs = this.#reported ?? this.#clock.now() - this.#startedAt;
        this.#reported = undefined;
        this.#inFlight = false;
        if (controller.signal.aborted || this.#controller !== controller) return;
        if (this.#visibility.hidden()) return;
        if (this.#pending) {
          this.#pending = false;
          this.#arm(Math.max(0, this.#startedAt + this.#gap() - this.#clock.now()), true);
        } else if (this.#wantConfirm) {
          this.#wantConfirm = false;
          this.#arm(
            Math.max(0, this.#startedAt + Math.max(CONFIRM_AFTER_MS, this.#gap()) - this.#clock.now()),
            true,
            true,
          );
        } else {
          const wait = this.#options.fallbackMs();
          if (wait !== undefined) this.#arm(this.#retry ? Math.min(FAILED_RETRY_MS, wait) : wait, false);
        }
      });
  }
}

/**
 * The clients whose daemon has been HEARD saying "something moved" at least once. A live feed alone proves nothing: an OLDER daemon
 * keeps the feed live and never says it, and a page that rested a minute on it would be slower than today for ever. Until the first
 * event of this kind, a page keeps today's rhythm.
 */
const heardFrom = new WeakSet<object>();

/** Whether this client hears the daemon's events right now: the feed is live, the client can listen, and its daemon has spoken. */
export const feedConnected = (client: Pick<UsageClient, 'subscribe' | 'feed'>): boolean =>
  client.subscribe !== undefined && client.feed?.isLive() === true && heardFrom.has(client);

/**
 * Lets `loop` hear the daemon's "something moved" event and the feed going live or dropping. A client without a feed (a test, the
 * CLI) hears nothing and the loop keeps today's rhythm. Returns what undoes it.
 */
export function listenFor(client: Pick<UsageClient, 'subscribe' | 'feed'>, loop: PacedLoop): () => void {
  const stops: (() => void)[] = [];
  if (client.subscribe !== undefined)
    stops.push(
      client.subscribe(FiguresChanged, () => {
        heardFrom.add(client);
        loop.event();
      }),
    );
  if (client.feed !== undefined)
    stops.push(
      client.feed.subscribeLive(live => {
        // Back: one read, by the gap; dropped: today's rhythm within what is left of the wait.
        if (live) loop.resume();
        else loop.refresh();
      }),
    );
  return () => {
    for (const stop of stops) stop();
  };
}
