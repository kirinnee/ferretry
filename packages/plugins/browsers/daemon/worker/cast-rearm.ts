import type { Page } from 'playwright-core';

/** Withheld frames in a row, per page, before the screens are told that the picture stopped. */
const MAX_CAST_REARMS = 8;
/** The wait before the nth ask is `n` times this, so a page still loading is given room to settle. */
const CAST_REARM_STEP_MS = 250;

/** From then on it is asked for seldom, for some minutes: whatever kept the picture back may be over. A page that never clears is not retried for ever. */
const LATE_REARM_MS = 10_000;
const MAX_LATE_REARMS = 30;

/** What an ask waits beyond two paces of a paced cast: the time Chrome itself takes to hand over a frame once it may. */
const CAST_REARM_PACE_MARGIN_MS = 50;

export interface CastRearmPorts {
  /** Starts the page's screencast afresh (stop, prime the scan, start): Chrome then renders its first frame of the new cast. */
  readonly restart: (page: Page, id: string) => Promise<void>;
  /** The page's current cast epoch, which moves on every stop; undefined once nothing streams it. */
  readonly epoch: (id: string) => number | undefined;
  /** The page's own work queue: a restart runs in order with the start, stop and resize requests of the same page. */
  readonly queue: (id: string, work: () => Promise<void>) => Promise<unknown>;
  /** Every quick ask was used and the page still has no fresh picture: said once. A late ask may still bring one. */
  readonly usedUp: (id: string) => void;
  /**
   * The time between pictures the page's cast is paced to (0 when it is not). A page that moves at a slow pace sends its next good frame
   * later than the first ask would wait, so the ask waits for two paces and a little over: a restart then hits a page that is only slow, not stuck.
   */
  readonly pace?: (id: string) => number;
  /** The worker's timers: the worker is a process of its own, with no kernel clock to ask. */
  readonly timers: {
    readonly set: (work: () => void, milliseconds: number) => unknown;
    readonly clear: (timer: never) => void;
  };
}

interface Asks {
  /** The cast these asks belong to: the one whose frame was withheld, then each cast a restart of theirs started. */
  epoch: number;
  attempts: number;
  timer: unknown;
  /** A restart of these asks is running on the page queue, so the cast it is starting is still theirs. */
  restarting: boolean;
  /** Said that they are used up. */
  told: boolean;
}

/**
 * ASKS A CAST FOR A FRESH FRAME WHEN THE GUARD WITHHELD THE ONE IT GOT.
 *
 * A page that is not moving gets one native frame from Chrome per screencast start and no more, so a frame the frame guard
 * (`capture/frame-window.ts`) withheld — a navigation or a write cleared its scan, a field turned sensitive — is the viewer's
 * whole picture, and it waits for ever. The withheld frame's own check has already primed the scan, and a restart primes it
 * again before Chrome renders anything, so the first frame of a restarted cast is inspected like every other.
 *
 * THE GUARD IS NOT TOUCHED AND NOTHING SKIPS IT: this only asks Chrome for more frames, every one of which still has to pass
 * `capture.frame`. Asks are bounded ({@link MAX_CAST_REARMS}, then {@link MAX_LATE_REARMS} slow ones), one per page at a time, and end the moment a frame goes out or
 * the viewer leaves ({@link settled}).
 *
 * A RESTART IS ORDINARY WORK ON THE PAGE'S QUEUE, not a side door around it. The timer only enqueues it; whether the cast is
 * still the one that was withheld is judged INSIDE the queue, after every start, stop and resize ahead of it has finished, so a
 * restart can neither outlive the last viewer nor race a resize into a second listener.
 *
 * A RESTART THAT IS REFUSED (the page could not be resized, Chrome did not start the cast) is asked for again in the same way and
 * within the same limit: somebody still watches, and nothing else would ever start the picture again.
 *
 * ASKS BELONG TO ONE CAST. A cast that replaced it from outside (a resize, a viewer joining) gets asks of its own, bounded
 * afresh, and the old cast's pending ask is cancelled: it could only judge itself stale and leave the new cast's withheld
 * first frame with nobody asking again.
 */
export class CastRearm {
  private readonly asks = new Map<string, Asks>();

  constructor(private readonly ports: CastRearmPorts) {}

  /** A frame of this cast was withheld, or the cast that was to replace it could not be started. */
  withheld(page: Page, id: string, epoch: number): void {
    // A frame of a cast already stopped or replaced: whatever replaced it reports its own frames.
    if (this.ports.epoch(id) !== epoch) return;
    const asks = this.asksFor(id, epoch);
    if (asks.timer !== undefined) return;
    if (asks.attempts >= MAX_CAST_REARMS) {
      if (!asks.told) this.ports.usedUp(id);
      asks.told = true;
      if (asks.attempts >= MAX_CAST_REARMS + MAX_LATE_REARMS) return;
    }
    asks.attempts += 1;
    asks.timer = this.ports.timers.set(
      () => {
        asks.timer = undefined;
        void this.ports
          .queue(id, async () => {
            if (this.asks.get(id) !== asks || this.ports.epoch(id) !== asks.epoch || page.isClosed()) return;
            asks.restarting = true;
            try {
              await this.ports.restart(page, id);
            } finally {
              asks.restarting = false;
              asks.epoch = this.ports.epoch(id) ?? asks.epoch;
            }
          })
          .catch(() => undefined);
      },
      asks.told
        ? LATE_REARM_MS
        : Math.max(CAST_REARM_STEP_MS * asks.attempts, 2 * (this.ports.pace?.(id) ?? 0) + CAST_REARM_PACE_MARGIN_MS),
    );
  }

  /** The asks of this cast: the page's own when they are for it (or their restart is starting it), else fresh ones. */
  private asksFor(id: string, epoch: number): Asks {
    const current = this.asks.get(id);
    if (current !== undefined && (current.epoch === epoch || current.restarting)) {
      current.epoch = epoch;
      return current;
    }
    this.settled(id);
    const asks: Asks = { epoch, attempts: 0, timer: undefined, restarting: false, told: false };
    this.asks.set(id, asks);
    return asks;
  }

  /** The page shows another document, which stayed: that the asks for the one before were used up says nothing about it. */
  renew(id: string): void {
    if (this.asks.get(id)?.told === true) this.settled(id);
  }

  /** A frame of this page went out, or its viewer left: the pending ask is cancelled and the count starts again. */
  settled(id: string): void {
    const asks = this.asks.get(id);
    if (asks?.timer !== undefined) this.ports.timers.clear(asks.timer as never);
    this.asks.delete(id);
  }

  /**
   * A refused prime leaves the first frame to inspect and fail closed, which on a still page means no picture at all, so it is
   * never silent. The worker has no log channel into the daemon (its stderr is drained and dropped), so the line is for whoever
   * runs the worker. It is a FIXED sentence: an error's own text is not masked here, and page content must never reach a log.
   */
  refused(): void {
    process.stderr.write('fy-browser-worker: the first-frame scan was refused; a fresh frame is asked for\n');
  }
}
