/** An observer of the screen a test moves itself: nothing is near until `come()`. Give the real one back with `restore()`. */
export function watchedScreen(): {
  readonly come: (target?: Element) => void;
  readonly go: () => void;
  readonly restore: () => void;
} {
  const real = globalThis.IntersectionObserver;
  const watched = new Map<Element, (entries: readonly { readonly isIntersecting: boolean }[]) => void>();
  globalThis.IntersectionObserver = class {
    readonly #tell: (entries: readonly { readonly isIntersecting: boolean }[]) => void;
    readonly #mine = new Set<Element>();
    constructor(tell: (entries: readonly { readonly isIntersecting: boolean }[]) => void) {
      this.#tell = tell;
    }
    observe(target: Element): void {
      this.#mine.add(target);
      watched.set(target, this.#tell);
    }
    disconnect(): void {
      for (const target of this.#mine) watched.delete(target);
    }
  } as unknown as typeof IntersectionObserver;
  const say = (isIntersecting: boolean, only?: Element): void => {
    for (const [target, tell] of [...watched]) if (only === undefined || only === target) tell([{ isIntersecting }]);
  };
  return {
    come: target => say(true, target),
    go: () => say(false),
    restore: () => {
      globalThis.IntersectionObserver = real;
    },
  };
}
