/**
 * The page stands in front of the person with everything on it in sight: whatever is watched is told so at once. A test page has no layout, so without this
 * nothing is ever in sight, and an answer that waits for its request to be seen never comes. Gives back what puts the browser's own watcher back.
 */
export function allInSight(): () => void {
  const real = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    #isOff = false;
    constructor(private readonly tell: (seen: readonly object[]) => void) {}
    observe(): void {
      queueMicrotask(() => {
        if (this.#isOff) return;
        this.tell([
          { isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 1 }, rootBounds: { height: 800 } },
        ]);
      });
    }
    unobserve(): void {}
    disconnect(): void {
      this.#isOff = true;
    }
  } as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = real;
  };
}
