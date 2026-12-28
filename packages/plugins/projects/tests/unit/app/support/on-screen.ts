import { ensureDom } from '@ferretry/app/testing';

/**
 * A stand-in for the browser's watcher of what is on the screen: the test says which elements are near it, and each watcher is told.
 * `using` puts it (or, with `undefined`, no watcher at all: everything counts as on screen) in place and gives back the way out.
 */
type Told = (entries: { readonly isIntersecting: boolean }[]) => void;

export class Screen {
  readonly #watched = new Map<Element, Told>();
  /** Where each watcher was asked to look from, and how far around it. */
  readonly asked: { readonly root: Element | null; readonly rootMargin: string | undefined }[] = [];

  /** The browser's class, for `globalThis.IntersectionObserver`. */
  watcher(): typeof IntersectionObserver {
    const watched = this.#watched;
    const asked = this.asked;
    return class {
      readonly #mine: Element[] = [];
      constructor(
        private readonly told: Told,
        options: { readonly root?: Element | null; readonly rootMargin?: string } = {},
      ) {
        asked.push({ root: options.root ?? null, rootMargin: options.rootMargin });
      }
      observe(element: Element): void {
        this.#mine.push(element);
        watched.set(element, this.told);
      }
      unobserve(element: Element): void {
        watched.delete(element);
      }
      disconnect(): void {
        for (const element of this.#mine) watched.delete(element);
      }
      takeRecords(): never[] {
        return [];
      }
    } as unknown as typeof IntersectionObserver;
  }

  /** Tells every watcher whether its element is on the screen now. */
  show(near: (element: Element) => boolean): void {
    for (const [element, told] of [...this.#watched]) told([{ isIntersecting: near(element) }]);
  }
}

/** Puts `watcher` in the browser's place; call the answer to put the old one back. The test window is built first: it brings its own. */
export const using = (watcher: typeof IntersectionObserver | undefined): (() => void) => {
  ensureDom();
  const real = globalThis.IntersectionObserver;
  (globalThis as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver = watcher;
  return () => {
    globalThis.IntersectionObserver = real;
  };
};
