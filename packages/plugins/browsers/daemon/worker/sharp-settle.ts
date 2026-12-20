/**
 * How long a page must send no change before it is "still" and gets a sharp picture. Measured (390x700, a moving page at 2x, see the
 * PR): long enough that a scrolling or animating page, whose frames come about every 16 ms, never reaches it, short enough that
 * the sharp picture follows the last change by about a tenth of a second.
 */
export const SHARP_SETTLE_MS = 150;

export interface SharpSettlePorts {
  /** The page's current cast epoch, which moves on every stop; undefined once nothing streams it. */
  readonly epoch: (id: string) => number | undefined;
  /** One sharp picture of the page, through the same guards as every frame (`capture.sharpFrame`). Rejects when it is withheld. */
  readonly take: (id: string) => Promise<string>;
  /** Sends the picture to the viewer. Called only when nothing changed since it was asked for, so it is never older than a frame already sent. */
  readonly send: (id: string, pixels: string) => void;
  /** The worker's timers: the worker is a process of its own, with no kernel clock to ask. */
  readonly timers: {
    readonly set: (work: () => void, milliseconds: number) => unknown;
    readonly clear: (timer: never) => void;
  };
}

interface Page {
  /** Screencast events seen so far: a picture is current only if none arrived while it was being taken. */
  changes: number;
  timer: unknown;
  /** A sharp picture is being taken right now: there is never a second one queued behind it. */
  taking: boolean;
}

/**
 * SENDS THE SHARP PICTURE OF A PAGE THAT HAS STOPPED MOVING.
 *
 * A page drawn at more than 1x is shown in two ways. While it moves, the screencast's own frames go out at once (they are always
 * CSS-sized, 1x, and cost what they always did). When it has been quiet for {@link SHARP_SETTLE_MS} one screenshot at the real scale
 * follows, so a still page is sharp and a moving one is fast. A page that never stops (a video, a spinner) never gets one: it
 * stays soft, and nothing queues behind it.
 *
 * THE ORDER IS KEPT: a screencast event cancels the wait, and a picture taken while one arrived is dropped, so a sharp picture is
 * never shown after a newer 1x frame. THE GUARDS ARE NOT REPEATED HERE: `take` is the frame guard's own sharp path (masking, clean-field
 * scan, pixel turn). Every timer belongs to one cast: a stop (a resize, the last viewer leaving, the page closing) cancels it, and a
 * wait that fires for a replaced cast does nothing.
 */
export class SharpSettle {
  private readonly pages = new Map<string, Page>();

  constructor(private readonly ports: SharpSettlePorts) {}

  /** The page sent a screencast event: it is not still. */
  moved(id: string): void {
    const page = this.of(id);
    page.changes += 1;
    this.cancel(page);
  }

  /** A 1x frame of this cast went out: if nothing moves for the wait, a sharp one follows. */
  settling(id: string, epoch: number): void {
    const page = this.of(id);
    this.cancel(page);
    page.timer = this.ports.timers.set(() => {
      page.timer = undefined;
      void this.shoot(id, epoch, page);
    }, SHARP_SETTLE_MS);
  }

  /** The cast ended (or the page closed): nothing is waited for any more. */
  stop(id: string): void {
    const page = this.pages.get(id);
    if (page === undefined) return;
    this.cancel(page);
    this.pages.delete(id);
  }

  private of(id: string): Page {
    const known = this.pages.get(id);
    if (known !== undefined) return known;
    const page: Page = { changes: 0, timer: undefined, taking: false };
    this.pages.set(id, page);
    return page;
  }

  private cancel(page: Page): void {
    if (page.timer === undefined) return;
    this.ports.timers.clear(page.timer as never);
    page.timer = undefined;
  }

  private async shoot(id: string, epoch: number, page: Page): Promise<void> {
    if (this.pages.get(id) !== page || this.ports.epoch(id) !== epoch) return;
    if (page.taking) {
      // The previous picture is still being taken (and will be dropped, a change arrived): ask again once it is done.
      this.settling(id, epoch);
      return;
    }
    page.taking = true;
    const asked = page.changes;
    try {
      const pixels = await this.ports.take(id);
      if (this.pages.get(id) === page && this.ports.epoch(id) === epoch && page.changes === asked)
        this.ports.send(id, pixels);
    } catch {
      // Withheld by the guard, or the page went away: the 1x frame already shown stays, and the next frame the page sends starts the wait again.
    } finally {
      page.taking = false;
    }
  }
}
