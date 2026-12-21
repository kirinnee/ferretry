import { describe, expect, it } from 'bun:test';
import { CONSOLE_WATCH_MS, ConsoleWatch } from '../../../../daemon/lib/session/console/index.ts';

/**
 * THE CONSOLE'S LEASE: an open Console polls a ferret's live pane, and that read is the only trace it leaves. The Warden's
 * "held" reads it, so a Console someone is reading is never typed into.
 */
const T0 = 1_800_000_000_000;

const clock = () => {
  let now = T0;
  return {
    nowMs: () => now,
    tick: (ms: number) => {
      now += ms;
    },
  };
};

describe('the Console lease', () => {
  it('invalidates a captured revision synchronously on a read and expiry, retaining it after pruning', () => {
    const time = clock();
    const watch = new ConsoleWatch(time.nowMs);
    expect(watch.revision('f1')).toBe(0);
    watch.read('f1');
    expect(watch.revision('f1')).toBe(1);
    watch.read('f1');
    expect(watch.revision('f1')).toBe(2);
    time.tick(CONSOLE_WATCH_MS);
    expect(watch.revision('f1')).toBe(3);
    expect(watch.revision('f1')).toBe(3);
    watch.read('f2');
    expect(watch.revision('f1')).toBe(3);
    watch.read('f1');
    expect(watch.revision('f1')).toBe(4);
    expect(watch.revision('other')).toBe(0);
  });
  it('should say nobody until a live read is made', () => {
    const watch = new ConsoleWatch(clock().nowMs);

    expect(watch.open('f1')).toBe(false);
  });

  it('should hold for three polls after the last read, and let go after', () => {
    const time = clock();
    const watch = new ConsoleWatch(time.nowMs);

    watch.read('f1');
    time.tick(CONSOLE_WATCH_MS - 1);
    expect(watch.open('f1')).toBe(true);
    time.tick(1);
    expect(watch.open('f1')).toBe(false);
  });

  it('should be extended by every poll, not started over from the first', () => {
    const time = clock();
    const watch = new ConsoleWatch(time.nowMs);

    watch.read('f1');
    time.tick(3_000);
    watch.read('f1');
    time.tick(CONSOLE_WATCH_MS - 1);
    expect(watch.open('f1')).toBe(true);
  });

  it('should be one ferret’s own: another ferret’s Console is not this one’s', () => {
    const watch = new ConsoleWatch(clock().nowMs);

    watch.read('f1');

    expect(watch.open('f1')).toBe(true);
    expect(watch.open('f2')).toBe(false);
  });

  it('should forget a ferret nobody reads any more', () => {
    const time = clock();
    const watch = new ConsoleWatch(time.nowMs);

    watch.read('f1');
    time.tick(CONSOLE_WATCH_MS);
    watch.read('f2');

    expect(watch.open('f1')).toBe(false);
    expect(watch.open('f2')).toBe(true);
  });

  it('should hold when the clock ran backwards, never let go early', () => {
    const time = clock();
    const watch = new ConsoleWatch(time.nowMs);

    watch.read('f1');
    time.tick(-60_000);

    expect(watch.open('f1')).toBe(true);
  });
});
