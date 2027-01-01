import { watchGrowth } from './page-growth.ts';
import { linesInView } from './page-lines.ts';
import { AROUND, type PageScroll, type ScrollMemory } from './scroll-memory.ts';

/** How long the box must stand before its place is noted. */
const REST_MS = 150;

interface Page {
  readonly region: HTMLElement;
  /** The box that scrolls the page: it stands around the region. */
  readonly around: HTMLElement;
  readonly memory: ScrollMemory;
  /** The history entry on screen. */
  readonly entry: () => string;
  /** The box is being put back: where it stands now is not the reader's place. */
  readonly putting: () => boolean;
}

/**
 * WHERE THE READER STANDS IN THE BOX AROUND THE PAGE. Written when the box has come to rest and when the page is left, never in each frame of
 * a scroll. What is drawn in view moves the line that is read and scrolls nothing, so the lines are noted again when they do not stand where
 * they were noted.
 */
export class AroundPlace {
  readonly #page: Page;
  readonly #unwatch: () => void;
  /** Where the box was last heard, until that is written. By the next moment the same box may hold the next page. */
  #moved: { readonly entry: string; readonly top: number } | undefined;
  #noted: { readonly entry: string; readonly place: PageScroll } | undefined;
  #rest: ReturnType<typeof setTimeout> | undefined;

  constructor(page: Page) {
    this.#page = page;
    page.around.addEventListener('scroll', this.#onScroll, { passive: true });
    globalThis.addEventListener('pagehide', this.#onLeave);
    this.#unwatch = watchGrowth(page.region, this.#onGrowth);
  }

  /** The place as it is now, with the lines in view. */
  note(): void {
    const { region, around, memory } = this.#page;
    const entry = this.#page.entry();
    const place = { [AROUND]: around.scrollTop, ...linesInView(region, around) };
    this.#moved = undefined;
    this.#noted = { entry, place };
    memory.rememberAround(entry, place);
  }

  /**
   * The page is left: what was heard last is written, without its lines. Nothing is measured here. Another page may stand in the box already,
   * and one that is being unloaded is no longer laid out as the reader saw it.
   */
  leave(): void {
    clearTimeout(this.#rest);
    this.#rest = undefined;
    if (this.#moved !== undefined) this.#page.memory.rememberAround(this.#moved.entry, { [AROUND]: this.#moved.top });
    this.#moved = undefined;
  }

  stop(): void {
    this.leave();
    this.#unwatch();
    this.#page.around.removeEventListener('scroll', this.#onScroll);
    globalThis.removeEventListener('pagehide', this.#onLeave);
  }

  readonly #onLeave = (): void => this.leave();

  readonly #onScroll = (event: Event): void => {
    if (event.target !== this.#page.around || this.#page.putting()) return;
    const entry = this.#page.entry();
    if (this.#moved !== undefined && this.#moved.entry !== entry) this.leave();
    this.#moved = { entry, top: this.#page.around.scrollTop };
    clearTimeout(this.#rest);
    this.#rest = setTimeout(this.#atRest, REST_MS);
  };

  /** It does not put the rest off: a page that changes all the time has a place too. */
  readonly #onGrowth = (): void => {
    if (this.#noted?.entry === this.#page.entry()) this.#rest ??= setTimeout(this.#atRest, REST_MS);
  };

  readonly #atRest = (): void => {
    clearTimeout(this.#rest);
    this.#rest = undefined;
    if (!this.#page.putting() && (this.#moved !== undefined || this.#linesMoved())) this.note();
  };

  #linesMoved(): boolean {
    const noted = this.#noted;
    if (noted?.entry !== this.#page.entry()) return false;
    const now = Object.entries(linesInView(this.#page.region, this.#page.around));
    return now.some(([line, at]) => Math.abs((noted.place[line] ?? Number.POSITIVE_INFINITY) - at) >= 1);
  }
}
