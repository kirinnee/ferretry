/**
 * Proves the dictation session host of a page: it tells a session when the tab is hidden (and stops
 * telling it once released), runs its timers through the page's own, and reads a monotonic clock,
 * falling back to the wall clock where the page has none.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import { browserSessionHost, type OnDeviceHostGlobalLike } from '../../../../app/lib/stt/on-device-host.ts';

type Listener = () => void;

const pageWith = (overrides: Partial<OnDeviceHostGlobalLike> = {}) => {
  const listeners = new Set<Listener>();
  const timers: { callback: () => void; milliseconds: number }[] = [];
  const cleared: unknown[] = [];
  const document = {
    visibilityState: 'visible',
    addEventListener: (_type: 'visibilitychange', listener: Listener) => void listeners.add(listener),
    removeEventListener: (_type: 'visibilitychange', listener: Listener) => void listeners.delete(listener),
  };
  const page: OnDeviceHostGlobalLike = {
    document,
    performance: { now: () => 1234.5 },
    setTimeout: (callback, milliseconds) => {
      timers.push({ callback, milliseconds });
      return timers.length;
    },
    clearTimeout: handle => void cleared.push(handle),
    ...overrides,
  };
  return { page, document, listeners, timers, cleared };
};

describe('browserSessionHost', () => {
  it('reports the tab going hidden, only while watched', () => {
    const { page, document, listeners } = pageWith();
    const host = browserSessionHost(page);
    let hidden = 0;
    const stop = host.watchHidden(() => (hidden += 1));
    should(listeners.size).equal(1);

    for (const listener of listeners) listener();
    should(hidden).equal(0);

    document.visibilityState = 'hidden';
    for (const listener of listeners) listener();
    should(hidden).equal(1);

    stop();
    should(listeners.size).equal(0);
  });

  it('watches nothing on a page without a document', () => {
    const host = browserSessionHost(pageWith({ document: undefined }).page);
    const stop = host.watchHidden(() => {
      throw new Error('never called');
    });
    should(stop()).be.undefined();
  });

  it('runs its timers through the page and reads the page’s clock', () => {
    const { page, timers, cleared } = pageWith();
    const host = browserSessionHost(page);
    let fired = 0;
    const handle = host.setTimeout(() => (fired += 1), 250);
    should(timers.map(timer => timer.milliseconds)).eql([250]);
    timers[0]?.callback();
    should(fired).equal(1);
    host.clearTimeout(handle);
    should(cleared).eql([handle]);
    should(host.now()).equal(1234.5);
  });

  it('falls back to the wall clock where the page has no performance clock', () => {
    const host = browserSessionHost(pageWith({ performance: undefined }).page);
    const before = Date.now();
    const now = host.now();
    should(now).be.within(before, Date.now());
  });
});
