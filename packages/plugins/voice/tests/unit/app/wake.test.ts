import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  POCKET_AFTER_MS,
  type IdleTimers,
  type WakeDocument,
  type WakeNavigator,
  finePointer,
  formatDataUsed,
  holdScreenAwake,
  stateWord,
  usePageVisible,
  watchIdle,
} from '../../../app/lib/voice-mode/wake.ts';

/**
 * Hands-free pieces that need no DOM: the Screen Wake Lock held while voice mode is on (re-acquired when the page comes back,
 * released on End, nothing when the browser has none), the idle watcher behind the pocket view, and the "Data used" text.
 */

/** A navigator whose wake lock can be watched: how many were asked for, how many are held, how many were let go. */
function fakeWakeLock(options: { reject?: boolean } = {}) {
  const log = { requests: 0, held: 0, released: 0 };
  const listeners = new Set<() => void>();
  const locks: { systemRelease: () => void }[] = [];
  const navigator: WakeNavigator = {
    wakeLock: {
      request: async () => {
        log.requests += 1;
        if (options.reject === true) throw new Error('NotAllowedError');
        log.held += 1;
        let done = false;
        const release = () => {
          if (done) return;
          done = true;
          log.held -= 1;
          log.released += 1;
          for (const listener of [...listeners]) listener();
        };
        locks.push({ systemRelease: release });
        return {
          release: async () => release(),
          addEventListener: (_type: 'release', listener: () => void) => {
            listeners.add(listener);
          },
        };
      },
    },
  };
  /** The system takes every held lock away, as a browser does when the page is hidden. */
  const systemRelease = () => {
    for (const lock of locks.splice(0)) lock.systemRelease();
  };
  return { navigator, log, systemRelease };
}

/** A document that can go hidden and come back. */
function fakeDocument() {
  let state = 'visible';
  const listeners = new Set<() => void>();
  const document: WakeDocument = {
    get visibilityState() {
      return state;
    },
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
  };
  return {
    document,
    set: (next: 'visible' | 'hidden') => {
      state = next;
      for (const listener of [...listeners]) listener();
    },
    listening: () => listeners.size,
  };
}

const flush = async () => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

describe('holdScreenAwake', () => {
  test('holds one screen wake lock from the moment voice mode is on, and releases it on End', async () => {
    const { navigator, log } = fakeWakeLock();
    const page = fakeDocument();
    const stop = holdScreenAwake(navigator, page.document);
    await flush();
    expect(log).toEqual({ requests: 1, held: 1, released: 0 });
    stop();
    await flush();
    expect(log).toEqual({ requests: 1, held: 0, released: 1 });
    expect(page.listening()).toBe(0);
  });

  test('the system takes it when the page goes hidden, and it is asked for again when the page is back', async () => {
    const { navigator, log, systemRelease } = fakeWakeLock();
    const page = fakeDocument();
    const stop = holdScreenAwake(navigator, page.document);
    await flush();
    systemRelease();
    page.set('hidden');
    // The browser lets go of a lock when the page is hidden: nothing is asked for while it stays hidden.
    await flush();
    expect(log.requests).toBe(1);
    page.set('visible');
    await flush();
    expect(log.requests).toBe(2);
    expect(log.held).toBe(1);
    stop();
    await flush();
    expect(log.held).toBe(0);
  });

  test('does not stack a second lock when the page comes back while one is still held', async () => {
    const { navigator, log } = fakeWakeLock();
    const page = fakeDocument();
    const stop = holdScreenAwake(navigator, page.document);
    await flush();
    page.set('visible');
    page.set('visible');
    await flush();
    expect(log.requests).toBe(1);
    stop();
  });

  test('a lock still being granted when End is pressed is released the moment it arrives', async () => {
    const { navigator, log } = fakeWakeLock();
    const page = fakeDocument();
    const stop = holdScreenAwake(navigator, page.document);
    stop();
    await flush();
    expect(log.held).toBe(0);
  });

  test('a browser without a wake lock does nothing, and neither does one that refuses', async () => {
    const page = fakeDocument();
    const stopNone = holdScreenAwake({}, page.document);
    const refusing = fakeWakeLock({ reject: true });
    const stopRefused = holdScreenAwake(refusing.navigator, page.document);
    await flush();
    expect(refusing.log.held).toBe(0);
    expect(() => {
      stopNone();
      stopRefused();
    }).not.toThrow();
  });
});

/** Timers that only move when told to, so 10 s of quiet takes no time. */
function fakeTimers() {
  let now = 0;
  const pending = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  const timers: IdleTimers = {
    set: (run, ms) => {
      const id = next;
      next += 1;
      pending.set(id, { at: now + ms, run });
      return id;
    },
    clear: id => {
      pending.delete(id as number);
    },
  };
  return {
    timers,
    advance: (ms: number) => {
      now += ms;
      for (const [id, timer] of [...pending]) {
        if (timer.at > now) continue;
        pending.delete(id);
        timer.run();
      }
    },
    waiting: () => pending.size,
  };
}

/** A page that can be touched. */
function fakeTouch() {
  const listeners = new Map<string, Set<(event: { target?: unknown }) => void>>();
  const target = {
    addEventListener: (type: string, listener: (event: { target?: unknown }) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(listener);
    },
    removeEventListener: (type: string, listener: (event: { target?: unknown }) => void) => {
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    target,
    touch: (type = 'pointerdown', on?: unknown) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener({ target: on });
    },
    count: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

describe('watchIdle: the pocket view', () => {
  test('is idle after ten seconds with no touch, and says so once', () => {
    const clock = fakeTimers();
    const page = fakeTouch();
    const told: boolean[] = [];
    watchIdle({
      target: page.target,
      afterMs: POCKET_AFTER_MS,
      timers: clock.timers,
      onChange: idle => told.push(idle),
    });
    clock.advance(POCKET_AFTER_MS - 1);
    expect(told).toEqual([]);
    clock.advance(1);
    expect(told).toEqual([true]);
    clock.advance(60_000);
    expect(told).toEqual([true]);
  });

  test('a touch starts the ten seconds again, and a touch while idle wakes it', () => {
    const clock = fakeTimers();
    const page = fakeTouch();
    const told: boolean[] = [];
    watchIdle({
      target: page.target,
      afterMs: POCKET_AFTER_MS,
      timers: clock.timers,
      onChange: idle => told.push(idle),
    });
    clock.advance(9_000);
    page.touch('touchstart');
    clock.advance(9_000);
    expect(told).toEqual([]);
    clock.advance(1_000);
    expect(told).toEqual([true]);
    page.touch('pointerdown');
    expect(told).toEqual([true, false]);
    clock.advance(POCKET_AFTER_MS);
    expect(told).toEqual([true, false, true]);
  });

  test('a touch the caller says to ignore (the End button) changes nothing', () => {
    const clock = fakeTimers();
    const page = fakeTouch();
    const end = {};
    const told: boolean[] = [];
    watchIdle({
      target: page.target,
      afterMs: POCKET_AFTER_MS,
      timers: clock.timers,
      ignore: event => event.target === end,
      onChange: idle => told.push(idle),
    });
    clock.advance(POCKET_AFTER_MS);
    page.touch('pointerdown', end);
    expect(told).toEqual([true]);
  });

  test('wake() ends idleness and starts the quiet period again', () => {
    const clock = fakeTimers();
    const page = fakeTouch();
    const told: boolean[] = [];
    const { wake } = watchIdle({
      target: page.target,
      afterMs: POCKET_AFTER_MS,
      timers: clock.timers,
      onChange: idle => told.push(idle),
    });
    clock.advance(POCKET_AFTER_MS);
    wake();
    expect(told).toEqual([true, false]);
    clock.advance(POCKET_AFTER_MS);
    expect(told).toEqual([true, false, true]);
  });

  test('stopping removes every listener and timer', () => {
    const clock = fakeTimers();
    const page = fakeTouch();
    const { stop } = watchIdle({
      target: page.target,
      afterMs: POCKET_AFTER_MS,
      timers: clock.timers,
      onChange: () => undefined,
    });
    expect(page.count()).toBeGreaterThan(0);
    stop();
    expect(page.count()).toBe(0);
    expect(clock.waiting()).toBe(0);
  });
});

describe('finePointer', () => {
  test('a mouse or trackpad (pointer: fine) is a desktop: no pocket view', () => {
    expect(finePointer({ matchMedia: query => ({ matches: query === '(pointer: fine)' }) })).toBe(true);
  });
  test('a touch screen is not, and a page that cannot tell is treated as a desktop', () => {
    expect(finePointer({ matchMedia: () => ({ matches: false }) })).toBe(false);
    expect(finePointer({})).toBe(true);
  });
});

describe('formatDataUsed', () => {
  test('says bytes, KB, MB and GB the way a data plan counts them', () => {
    expect(formatDataUsed(0)).toBe('0 KB');
    expect(formatDataUsed(940)).toBe('1 KB');
    expect(formatDataUsed(54_000)).toBe('54 KB');
    expect(formatDataUsed(1_250_000)).toBe('1.3 MB');
    expect(formatDataUsed(12_345_678)).toBe('12 MB');
    expect(formatDataUsed(2_400_000_000)).toBe('2.4 GB');
  });
});

describe('stateWord', () => {
  test('names every state the machine can be in with one word', () => {
    expect(stateWord('listening')).toBe('Listening');
    expect(stateWord('hearing')).toBe('Hearing');
    expect(stateWord('working')).toBe('Working');
    expect(stateWord('muted')).toBe('Muted');
    expect(stateWord('loading')).toBe('Starting');
  });
});

describe('usePageVisible (V-11 review M3)', () => {
  test('a page drawn on a server counts as showing', () => {
    const Probe = () => createElement('i', { 'data-visible': String(usePageVisible()) });
    expect(renderToString(createElement(Probe))).toContain('data-visible="true"');
  });
});
