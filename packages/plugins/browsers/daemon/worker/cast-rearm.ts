import type { Page } from 'playwright-core';

/** Withheld frames in a row, per page, before the worker stops asking for another: a page that never clears is not retried for ever. */
const MAX_CAST_REARMS = 8;
/** The wait before the nth ask is `n` times this, so a page still loading is given room to settle. */
const CAST_REARM_STEP_MS = 250;

export interface CastRearmPorts {
  /** Starts the page's screencast afresh (stop, prime the scan, start): Chrome then renders its first frame of the new cast. */
  readonly restart: (page: Page, id: string) => Promise<void>;
  /** The page's current cast epoch, which moves on every stop; undefined once nothing streams it. */
  readonly epoch: (id: string) => number | undefined;
  /** The worker's timer: the worker is a process of its own, with no kernel clock to ask. */
  readonly after: (work: () => void, milliseconds: number) => unknown;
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
 * `capture.frame`. Asks are bounded ({@link MAX_CAST_REARMS}) and end the moment a frame goes out.
 */
export class CastRearm {
  private readonly asked = new Map<string, number>();

  constructor(private readonly ports: CastRearmPorts) {}

  /** A frame of this cast was withheld. */
  withheld(page: Page, id: string, epoch: number): void {
    const attempt = (this.asked.get(id) ?? 0) + 1;
    if (attempt > MAX_CAST_REARMS) return;
    this.asked.set(id, attempt);
    this.ports.after(() => {
      if (this.ports.epoch(id) !== epoch || page.isClosed()) return;
      void this.ports.restart(page, id).catch(() => undefined);
    }, CAST_REARM_STEP_MS * attempt);
  }

  /** A frame of this page went out, or its viewer left: the count starts again. */
  settled(id: string): void {
    this.asked.delete(id);
  }

  /**
   * A refused prime leaves the first frame to inspect and fail closed, which on a still page means no picture at all, so it is
   * never silent. The worker has no log channel into the daemon (its stderr is drained and dropped): the line is for whoever
   * runs the worker, and `reason` is the worker's masked one-line error text.
   */
  refused(reason: string): void {
    process.stderr.write(
      `fy-browser-worker: the first-frame scan was refused (${reason}); a fresh frame is asked for\n`,
    );
  }
}
