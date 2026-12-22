/**
 * TELLING THE DAEMON THAT A PAGE'S NAME, ADDRESS OR ICON MOVED (the worker's half of `browsers.page-changed` `updated`).
 *
 * A page's title, address and tab icon are born HERE, in Chrome, and nothing used to say so: the daemon only learned them when a
 * list was read, and the app reads a live list once in two minutes. So a tab opened by the person kept "New tab" and the globe
 * until the app reloaded. The worker now says "this page changed" and the daemon wakes whoever reads; the record carries no
 * title, address or icon (the read is the truth), so a page script can never put its own text on the feed.
 *
 * BOUNDED: a page that rewrites its title many times a second asks many times a second, and every read it causes carries every
 * page's icon again. One page is told at most once per {@link PAGE_CHANGE_MIN_GAP_MS}: the first ask goes at once, the rest of
 * a burst become ONE record at the end of the gap. A page that has gone on changing for {@link BUSY_AFTER_RECORDS} records in a
 * row is told at most once per {@link PAGE_BUSY_GAP_MS} until it has been quiet for {@link PAGE_QUIET_MS}; its LAST change is
 * always told, at the end of the gap in force.
 */

/** The shortest time between two records for one page. */
export const PAGE_CHANGE_MIN_GAP_MS = 500;
/** The shortest time between two records for a page that keeps changing. */
export const PAGE_BUSY_GAP_MS = 5_000;
/** How many records in a row make a page "keeps changing". */
export const BUSY_AFTER_RECORDS = 3;
/** How long with no change at all makes a page quiet again. */
export const PAGE_QUIET_MS = 5_000;

/** The clock this needs: a time that never goes back (`performance.now`) and a timer that can be cancelled. */
export interface PageChangeClock {
  now(): number;
  after(delayMs: number, action: () => void): () => void;
}

interface Told {
  lastRecord: number | undefined;
  lastNote: number;
  records: number;
  waiting?: () => void;
}

export class PageChangeAnnouncer {
  readonly #pages = new Map<string, Told>();

  constructor(
    private readonly tell: (pageId: string) => void,
    private readonly clock: PageChangeClock,
  ) {}

  /**
   * Something about this page may have changed: tell the daemon now, or at the end of the gap since the last record.
   * `watched` is true only for a change the title watch found: only that can make a page "busy". Any other change (a load, a
   * navigation, an icon) is ordinary browsing, so it clears the busy count and works the wait out again from the short gap.
   */
  note(pageId: string, watched = false): void {
    const now = this.clock.now();
    let page = this.#pages.get(pageId);
    if (page === undefined) {
      page = { lastRecord: undefined, lastNote: now, records: 0 };
      this.#pages.set(pageId, page);
    }
    const quiet = now - page.lastNote >= PAGE_QUIET_MS;
    page.lastNote = now;
    if (quiet || !watched) page.records = 0;
    if (!watched && page.waiting !== undefined) {
      page.waiting();
      delete page.waiting;
    }
    if (page.waiting !== undefined) return;
    const gap = page.records >= BUSY_AFTER_RECORDS ? PAGE_BUSY_GAP_MS : PAGE_CHANGE_MIN_GAP_MS;
    const wait = page.lastRecord === undefined ? 0 : page.lastRecord + gap - now;
    if (wait <= 0) {
      this.#send(pageId, page);
      return;
    }
    const held = page;
    page.waiting = this.clock.after(wait, () => {
      delete held.waiting;
      if (this.#pages.get(pageId) === held) this.#send(pageId, held);
    });
  }

  /** The page is gone: nothing more is said about it, and nothing it left waiting is kept. */
  forget(pageId: string): void {
    this.#pages.get(pageId)?.waiting?.();
    this.#pages.delete(pageId);
  }

  #send(pageId: string, page: Told): void {
    page.lastRecord = this.clock.now();
    page.records += 1;
    try {
      this.tell(pageId);
    } catch {
      // A wake-up only: a record that could not be written is the next one's to carry.
    }
  }
}
