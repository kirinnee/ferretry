import { afterAll, beforeAll } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';

/** The screen of a test that draws: a chart or an animation that waits for it is near it at once, and nothing else is ever told anything (as in the test's own page). */
export const NEAR_SCREEN = class {
  readonly #tell: IntersectionObserverCallback;
  constructor(tell: IntersectionObserverCallback) {
    this.#tell = tell;
  }
  observe(target: Element): void {
    if (target.classList.contains('fy-hm-drawing-far'))
      this.#tell([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
  }
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof IntersectionObserver;

/** In a test file that draws charts and animations: they are near the screen. */
export function drawAtOnce(): void {
  // The page of the tests brings a screen of its own the first time one is mounted: it is made before this one is put in its place.
  ensureDom();
  const observer = globalThis.IntersectionObserver;
  beforeAll(() => {
    globalThis.IntersectionObserver = NEAR_SCREEN;
  });
  afterAll(() => {
    globalThis.IntersectionObserver = observer;
  });
}
