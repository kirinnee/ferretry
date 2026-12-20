/**
 * How long a page must send no change before it is "still" and gets a sharp picture. Long enough that a scrolling or animating page,
 * whose frames come about every 16 ms, never reaches it; short enough that the sharp picture follows the last change by about a
 * tenth of a second (measured in the PR).
 */
export const SHARP_SETTLE_MS = 150;
/**
 * How long after a sharp picture was taken the page's own screencast frames still belong to the taking. Measured: Chrome redraws the
 * page for a screenshot and the screencast reports it, one frame while the shot runs and one 2 to 11 ms after it ends (at any scale).
 * Counted as changes they would cancel the very picture that caused them, for ever. A person's input is never taken for one: it waits
 * for the shot's pixel turn and then ends the window ({@link SharpSettle.touched}). What is lost is only a change the page makes
 * by itself in the few milliseconds of a shot, which shows at its next one.
 */
export const SHARP_ECHO_MS = 15;

export interface SharpSettlePorts {
  /** The page's current cast epoch, which moves on every stop; undefined once nothing streams it. */
  readonly epoch: (id: string) => number | undefined;
  /** One sharp picture of the page, through the same guards as every frame (`capture.sharpFrame`). Rejects when it is withheld. */
  readonly take: (id: string) => Promise<string>;
  /** Sends the picture to the viewer. Called only when nothing changed since it was asked for, so it is never older than a frame already sent. */
  readonly send: (id: string, pixels: string) => void;
  /** The worker's clock, in milliseconds. */
  readonly now: () => number;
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
  /** When the last picture was taken (the end of its echo starts here). */
  tookAt: number | undefined;
  /** The sharp picture is what the viewer shows now: a frame that repeats the last 1x one changes nothing. */
  shown: boolean;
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

  /**
   * The page sent a screencast event. Returns true when it is only the echo of our own shot ({@link SHARP_ECHO_MS}): the caller drops it
   * and nothing here changes. Otherwise the page is not still: the wait is cancelled and a picture being taken is dropped.
   */
  arrived(id: string): boolean {
    const page = this.of(id);
    if (page.taking || (page.tookAt !== undefined && this.ports.now() - page.tookAt < SHARP_ECHO_MS)) return true;
    page.changes += 1;
    this.cancel(page);
    return false;
  }

  /**
   * The page was acted on (an input is being sent): whatever it shows next is a change, never the echo of a shot, and a picture that
   * was being taken is older than it.
   */
  touched(id: string): void {
    const page = this.of(id);
    page.changes += 1;
    page.tookAt = undefined;
    this.cancel(page);
  }

  /** A 1x frame of this cast went out: the viewer shows it, and if nothing moves for the wait, a sharp one follows. */
  settling(id: string, epoch: number): void {
    const page = this.of(id);
    page.shown = false;
    this.arm(id, epoch, page);
  }

  /** A frame that repeats the last 1x one arrived: nothing changed, so a sharp picture already shown stays, and one not shown yet is waited for. */
  unchanged(id: string, epoch: number): void {
    const page = this.of(id);
    if (!page.shown) this.arm(id, epoch, page);
  }

  /** The cast ended (or the page closed): nothing is waited for any more. */
  stop(id: string): void {
    const page = this.pages.get(id);
    if (page === undefined) return;
    this.cancel(page);
    this.pages.delete(id);
  }

  private arm(id: string, epoch: number, page: Page): void {
    this.cancel(page);
    page.timer = this.ports.timers.set(() => {
      page.timer = undefined;
      void this.shoot(id, epoch, page);
    }, SHARP_SETTLE_MS);
  }

  private of(id: string): Page {
    const known = this.pages.get(id);
    if (known !== undefined) return known;
    const page: Page = { changes: 0, timer: undefined, taking: false, tookAt: undefined, shown: false };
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
      this.arm(id, epoch, page);
      return;
    }
    page.taking = true;
    const asked = page.changes;
    try {
      const pixels = await this.ports.take(id);
      if (this.pages.get(id) === page && this.ports.epoch(id) === epoch && page.changes === asked) {
        this.ports.send(id, pixels);
        page.shown = true;
      }
    } catch {
      // Withheld by the guard, or the page went away: the 1x frame already shown stays, and the next frame the page sends starts the wait again.
    } finally {
      page.taking = false;
      page.tookAt = page.changes === asked ? this.ports.now() : undefined;
    }
  }
}
