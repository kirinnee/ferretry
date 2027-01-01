import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { watchNear } from '../../../app/watch-near.ts';

ensureDom();
const real = {
  observer: globalThis.IntersectionObserver,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  idle: globalThis.requestIdleCallback,
  cancelIdle: globalThis.cancelIdleCallback,
  now: performance.now,
  window: globalThis.window,
};
const element = {} as Element;
let box: Element;
let now: number;
/** What was asked of the browser: how far is looked, a way to answer, and whether it still looks. */
let looks: { options: IntersectionObserverInit; shows: (near: boolean) => void; over: boolean }[];
/** The one wait there can be, and the one quiet moment that is asked for after it. */
let rest: { run: () => void; ms: number } | undefined;
let quiet: (() => void) | undefined;
let said: boolean[];

beforeEach(() => {
  looks = [];
  said = [];
  box = new EventTarget() as Element;
  now = 10_000;
  performance.now = () => now;
  rest = quiet = undefined;
  globalThis.IntersectionObserver = class {
    readonly #look: (typeof looks)[number];
    constructor(tell: IntersectionObserverCallback, options: IntersectionObserverInit) {
      const shows = (isIntersecting: boolean): void =>
        tell([{ isIntersecting } as IntersectionObserverEntry], this as never);
      this.#look = { options, shows, over: false };
      looks.push(this.#look);
    }
    observe(): void {}
    disconnect(): void {
      this.#look.over = true;
    }
  } as unknown as typeof IntersectionObserver;
  globalThis.setTimeout = ((run: () => void, ms: number) => {
    rest = { run, ms };
    return 1;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = (() => {
    rest = undefined;
  }) as typeof clearTimeout;
  globalThis.requestIdleCallback = (run => {
    quiet = run as () => void;
    return 1;
  }) as typeof requestIdleCallback;
  globalThis.cancelIdleCallback = () => {
    quiet = undefined;
  };
});
afterEach(() => {
  performance.now = real.now;
  globalThis.window = real.window;
  globalThis.IntersectionObserver = real.observer;
  globalThis.setTimeout = real.setTimeout;
  globalThis.clearTimeout = real.clearTimeout;
  globalThis.requestIdleCallback = real.idle;
  globalThis.cancelIdleCallback = real.cancelIdle;
});

const watch = (): (() => void) => watchNear(element, { box, ahead: '600px' }, near => said.push(near));
const near = (is: boolean): void => looks.find(look => look.options.rootMargin === '600px')?.shows(is);
const inSight = (is: boolean): void => looks.find(look => look.options.rootMargin === undefined)?.shows(is);

describe('what is near what is read', () => {
  it('is looked at around the box it is given, ahead and in sight', () => {
    watch();
    expect(looks.map(look => look.options)).toEqual([{ root: box, rootMargin: '600px' }, { root: box }]);
  });

  it.each([
    ['stood there from the start', false],
    ['came near because the page scrolled itself, to its end or to where it was left', true],
  ])('waits for the page to come to rest when it %s, out of sight: the words come first', (_, scrolled) => {
    watch();
    if (scrolled) {
      near(false);
      box.dispatchEvent(new Event('scroll'));
    }
    near(true);
    inSight(false);
    expect(said).toEqual([]);
    expect(rest?.ms).toBe(500);
    rest?.run();
    expect(said).toEqual([]);
    quiet?.();
    expect(said).toEqual([true]);
  });

  it('is near after the rest alone in a browser that cannot say when it is quiet', () => {
    (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback = undefined;
    watch();
    near(true);
    rest?.run();
    expect(said).toEqual([true]);
  });

  it('is near at once when it is in sight or comes into sight, and is said once', () => {
    watch();
    near(true);
    inSight(true);
    expect(said).toEqual([true]);
    expect(rest).toBeUndefined();
    inSight(false);
    expect(said).toEqual([true]);
  });

  it.each(['wheel', 'touchmove', 'keydown', 'pointerdown'])(
    'is near at once when a person scrolls to it (%s), far again when they go on, and near at once when they come back',
    hand => {
      watch();
      near(false);
      box.dispatchEvent(new Event(hand));
      near(true);
      near(false);
      near(true);
      expect([said, rest]).toEqual([[true, false, true], undefined]);
    },
  );

  it('is near at once as long as the scrolling goes on that a finger set going, and not when the page moves later by itself', () => {
    watch();
    near(false);
    box.dispatchEvent(new Event('touchmove'));
    for (let frame = 0; frame < 10; frame += 1) {
      now += 400;
      box.dispatchEvent(new Event('scroll'));
    }
    near(true);
    near(false);
    expect(said).toEqual([true, false]);
    now += 500;
    box.dispatchEvent(new Event('scroll'));
    near(true);
    expect([said, rest?.ms]).toEqual([[true, false], 500]);
  });

  it('listens to the window when no box is given, where the press that opens a page is no scrolling', () => {
    // One of this row's own: the tests' window is shared, and another file may have scrolled it at a later time than this row's.
    globalThis.window = new EventTarget() as typeof window;
    watchNear(element, { box: null, ahead: '600px' }, each => said.push(each));
    window.dispatchEvent(new Event('pointerdown'));
    near(true);
    expect([said, rest?.ms]).toEqual([[], 500]);
    near(false);
    window.dispatchEvent(new Event('wheel'));
    near(true);
    expect(said).toEqual([true]);
  });

  it('is near at once when a person begins to scroll while it waits; a press alone, or the page’s own scrolling, does not end the wait', () => {
    watch();
    near(true);
    box.dispatchEvent(new Event('scroll'));
    box.dispatchEvent(new Event('pointerdown'));
    expect([said, rest?.ms]).toEqual([[], 500]);
    box.dispatchEvent(new Event('wheel'));
    box.dispatchEvent(new Event('scroll'));
    box.dispatchEvent(new Event('scroll'));
    expect([said, rest]).toEqual([[true], undefined]);
  });

  it('is not near any more when it went, or nobody asks any longer, before the page came to rest', () => {
    watch();
    near(true);
    near(false);
    expect([rest, said]).toEqual([undefined, []]);
    const stop = watch();
    looks = looks.slice(2);
    near(true);
    rest?.run();
    stop();
    expect([quiet, said, looks.map(look => look.over)]).toEqual([undefined, [], [true, true]]);
  });

  it('is near where nothing can look', () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    watch()();
    expect(said).toEqual([true]);
  });
});
