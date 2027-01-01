import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { watchNear } from '../../../app/watch-near.ts';

const real = {
  observer: globalThis.IntersectionObserver,
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  idle: globalThis.requestIdleCallback,
  cancelIdle: globalThis.cancelIdleCallback,
};
const element = {} as Element;
const box = {} as Element;
/** What was asked of the browser: how far is looked, a way to answer, and whether it still looks. */
let looks: { options: IntersectionObserverInit; shows: (near: boolean) => void; over: boolean }[];
/** The one wait there can be, and the one quiet moment that is asked for after it. */
let rest: { run: () => void; ms: number } | undefined;
let quiet: (() => void) | undefined;
let said: boolean[];

beforeEach(() => {
  looks = [];
  said = [];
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

  it('waits for the page to come to rest when it stood there from the start, out of sight: the words come first', () => {
    watch();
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

  it('is near at once when somebody scrolls to it, far again when they go on, and near at once when they come back', () => {
    watch();
    near(false);
    expect(said).toEqual([]);
    near(true);
    near(false);
    near(true);
    expect(said).toEqual([true, false, true]);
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
