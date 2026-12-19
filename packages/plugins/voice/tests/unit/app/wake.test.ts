import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  type WakeDocument,
  type WakeNavigator,
  holdScreenAwake,
  usePageVisible,
} from '../../../app/lib/voice-mode/wake.ts';

/**
 * Hands-free pieces that need no DOM: the Screen Wake Lock held while voice mode is on (re-acquired when the page comes back,
 * released on End, nothing when the browser has none).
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

describe('usePageVisible (V-11 review M3)', () => {
  test('a page drawn on a server counts as showing', () => {
    const Probe = () => createElement('i', { 'data-visible': String(usePageVisible()) });
    expect(renderToString(createElement(Probe))).toContain('data-visible="true"');
  });
});
