/**
 * TELLING THE DAEMON THAT A PAGE'S NAME, ADDRESS OR ICON MOVED (the worker's half of `browsers.page-changed` `updated`).
 *
 * A page's title, address and tab icon are born HERE, in Chrome, and nothing used to say so: the daemon only learned them when a
 * list was read, and the app reads a live list once in two minutes. So a tab opened by the person kept "New tab" and the globe
 * until the app reloaded. The worker now says "this page changed" and the daemon wakes whoever reads; the record carries no
 * title, address or icon (the read is the truth), so a page script can never put its own text on the feed.
 *
 * BOUNDED: a page that rewrites its title many times a second asks many times a second. One page is told at most once per
 * {@link PAGE_CHANGE_MIN_GAP_MS}: the first ask goes at once, the rest of a burst become ONE record at the end of the gap.
 */

/** The shortest time between two records for one page. */
export const PAGE_CHANGE_MIN_GAP_MS = 500;

/** The clock this needs: the time now and a timer that can be cancelled. */
export interface PageChangeClock {
  now(): number;
  after(delayMs: number, action: () => void): () => void;
}

export class PageChangeAnnouncer {
  readonly #lastTold = new Map<string, number>();
  readonly #waiting = new Map<string, () => void>();

  constructor(
    private readonly tell: (pageId: string) => void,
    private readonly clock: PageChangeClock,
  ) {}

  /** Something about this page may have changed: tell the daemon now, or at the end of the gap since the last record. */
  note(pageId: string): void {
    if (this.#waiting.has(pageId)) return;
    const now = this.clock.now();
    const last = this.#lastTold.get(pageId);
    const wait = last === undefined ? 0 : last + PAGE_CHANGE_MIN_GAP_MS - now;
    if (wait <= 0) {
      this.#send(pageId, now);
      return;
    }
    this.#waiting.set(
      pageId,
      this.clock.after(wait, () => {
        this.#waiting.delete(pageId);
        this.#send(pageId, this.clock.now());
      }),
    );
  }

  /** The page is gone: nothing more is said about it, and nothing it left waiting is kept. */
  forget(pageId: string): void {
    this.#waiting.get(pageId)?.();
    this.#waiting.delete(pageId);
    this.#lastTold.delete(pageId);
  }

  #send(pageId: string, now: number): void {
    this.#lastTold.set(pageId, now);
    try {
      this.tell(pageId);
    } catch {
      // A wake-up only: a record that could not be written is the next one's to carry.
    }
  }
}
