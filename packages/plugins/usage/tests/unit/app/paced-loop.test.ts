import { describe, expect, it } from 'bun:test';
import {
  CONNECTED_FALLBACK_MS,
  COST_FACTOR,
  EVENT_GAP_MS,
  FAILED_RETRY_MS,
  type LoopClock,
  MAX_SPACING_MS,
  PacedLoop,
  QUIET_GAP_MS,
  readFailed,
  readOk,
  realClock,
  restingWait,
  type Visibility,
} from '../../../app/features/live/paced-loop.ts';

/** A clock that only moves when told, with the timers it was given, in due order. */
function manual() {
  let now = 0;
  const timers: { id: number; due: number; run: () => void }[] = [];
  let next = 1;
  const clock: LoopClock = {
    now: () => now,
    setTimer: (run, delay) => {
      const id = next++;
      timers.push({ id, due: now + delay, run });
      return id;
    },
    clearTimer: id => {
      const at = timers.findIndex(timer => timer.id === id);
      if (at >= 0) timers.splice(at, 1);
    },
  };
  const settle = async () => {
    for (let n = 0; n < 6; n += 1) await Promise.resolve();
  };
  return {
    clock,
    timers: () => timers.length,
    advance: async (ms: number) => {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.due - b.due);
        const first = timers[0];
        if (first === undefined || first.due > end) break;
        timers.shift();
        now = Math.max(now, first.due);
        first.run();
        await settle();
      }
      now = end;
      await settle();
    },
    settle,
    now: () => now,
  };
}

/** A read that takes `took` ms of the manual clock and answers `changed` from a queue (true when the queue is empty). */
function reads(m: ReturnType<typeof manual>, took = 0, answers: boolean[] = []) {
  const starts: number[] = [];
  let open = 0;
  let most = 0;
  const read = async (_signal: AbortSignal) => {
    starts.push(m.now());
    open += 1;
    most = Math.max(most, open);
    if (took > 0) await new Promise<void>(resolve => m.clock.setTimer(resolve, took));
    open -= 1;
    return readOk(answers.shift() ?? true, false);
  };
  return { read, starts, most: () => most };
}

const loop = (
  m: ReturnType<typeof manual>,
  r: ReturnType<typeof reads>,
  extra: { connected?: boolean; costly?: boolean } = {},
) =>
  new PacedLoop({
    read: r.read,
    fallbackMs: () => (extra.connected === false ? 5_000 : CONNECTED_FALLBACK_MS),
    ...(extra.costly === undefined ? {} : { costly: extra.costly }),
    clock: m.clock,
  });

const CONFIRM_MS = 3_000;

describe('usage#0 the paced loop', () => {
  it('reads at once, then on the slow fallback while the feed is connected', async () => {
    const m = manual();
    const r = reads(m);
    loop(m, r).start();
    await m.settle();
    expect(r.starts).toEqual([0]);
    await m.advance(CONNECTED_FALLBACK_MS - 1);
    expect(r.starts).toEqual([0]);
    await m.advance(1);
    expect(r.starts).toEqual([0, CONNECTED_FALLBACK_MS]);
  });

  it('keeps today’s rhythm while the feed is not connected', async () => {
    const m = manual();
    const r = reads(m);
    loop(m, r, { connected: false }).start();
    await m.settle();
    await m.advance(15_000);
    expect(r.starts).toEqual([0, 5_000, 10_000, 15_000]);
  });

  it('an event reads at once when the gap has passed, and never more than once per 2.5 s', async () => {
    const m = manual();
    const r = reads(m);
    const l = loop(m, r);
    l.start();
    await m.settle();
    await m.advance(10_000);
    l.event();
    await m.advance(0);
    expect(r.starts).toEqual([0, 10_000]);
    for (let n = 0; n < 20; n += 1) l.event();
    await m.advance(EVENT_GAP_MS - 1);
    expect(r.starts).toEqual([0, 10_000]);
    await m.advance(1);
    expect(r.starts).toEqual([0, 10_000, 10_000 + EVENT_GAP_MS]);
  });

  it('events during a read ask for ONE more read after it, never a second one at the same time', async () => {
    const m = manual();
    const r = reads(m, 1_000);
    const l = loop(m, r);
    l.start();
    await m.advance(500);
    for (let n = 0; n < 5; n += 1) l.event();
    await m.advance(5_000);
    expect(r.most()).toBe(1);
    expect(r.starts).toEqual([0, EVENT_GAP_MS]);
  });

  it('two event reads that found nothing slow the page to one per 5 s; one that finds something brings 2.5 s back', async () => {
    const m = manual();
    const r = reads(m, 0, [true, false, false, true]);
    const l = loop(m, r);
    l.start();
    await m.settle();
    const fire = async () => {
      l.event();
      await m.advance(0);
    };
    // Two event reads in a row that find nothing new (read 2 at 2.5 s, read 3 at 5 s).
    await m.advance(EVENT_GAP_MS);
    await fire();
    await m.advance(EVENT_GAP_MS);
    await fire();
    expect(r.starts).toEqual([0, EVENT_GAP_MS, 2 * EVENT_GAP_MS]);
    // The next event waits 5 s after the last read started.
    await m.advance(EVENT_GAP_MS);
    await fire();
    await m.advance(QUIET_GAP_MS - EVENT_GAP_MS - 1);
    expect(r.starts).toHaveLength(3);
    await m.advance(1);
    expect(r.starts).toEqual([0, EVENT_GAP_MS, 2 * EVENT_GAP_MS, 2 * EVENT_GAP_MS + QUIET_GAP_MS]);
    // That read found something: the gap is 2.5 s again.
    l.event();
    await m.advance(EVENT_GAP_MS);
    expect(r.starts).toHaveLength(5);
    expect(r.starts[4]).toBe(2 * EVENT_GAP_MS + QUIET_GAP_MS + EVENT_GAP_MS);
  });

  it('a page whose reads are not cheap keeps 50 times the last read between reads', async () => {
    const m = manual();
    const r = reads(m, 300);
    const l = loop(m, r, { costly: true });
    l.start();
    await m.advance(300);
    l.event();
    await m.advance(COST_FACTOR * 300 - 301);
    expect(r.starts).toEqual([0]);
    await m.advance(1);
    expect(r.starts).toEqual([0, COST_FACTOR * 300]);
  });

  it('a stopped loop reads nothing, hears nothing and holds no timer', async () => {
    const m = manual();
    const r = reads(m);
    const l = loop(m, r);
    l.start();
    await m.settle();
    l.stop();
    l.event();
    await m.advance(CONNECTED_FALLBACK_MS * 2);
    expect(r.starts).toEqual([0]);
    expect(m.timers()).toBe(0);
  });

  it('whatever one read took, the wait for the next never passes 60 s (a prompt is not a reason to freeze the page)', async () => {
    const m = manual();
    const r = reads(m, 20_000);
    const l = loop(m, r, { costly: true });
    l.start();
    await m.advance(20_000);
    l.event();
    await m.advance(MAX_SPACING_MS - 20_001);
    expect(r.starts).toEqual([0]);
    await m.advance(2);
    expect(r.starts).toEqual([0, MAX_SPACING_MS]);
  });

  it('a read that failed is asked again in 5 s whatever the feed says, and its time is not the cost of a read', async () => {
    const m = manual();
    const starts: number[] = [];
    const answers = [
      { took: 30_000, outcome: readFailed },
      { took: 0, outcome: readOk(true, false) },
    ];
    const l = new PacedLoop({
      costly: true,
      fallbackMs: () => CONNECTED_FALLBACK_MS,
      read: async () => {
        starts.push(m.now());
        const next = answers.shift() ?? { took: 0, outcome: readOk(true, false) };
        if (next.took > 0) await new Promise<void>(resolve => m.clock.setTimer(resolve, next.took));
        return next.outcome;
      },
      clock: m.clock,
    });
    l.start();
    await m.advance(30_000 + FAILED_RETRY_MS);
    expect(starts).toEqual([0, 30_000 + FAILED_RETRY_MS]);
    // The failed read took 30 s (a prompt): it did not become the cost, so an event is not held back 60 s by it.
    l.event();
    await m.advance(EVENT_GAP_MS);
    expect(starts).toHaveLength(3);
  });

  it('the feed coming back reads once at once; a read under way gets one after it', async () => {
    const m = manual();
    const r = reads(m);
    const l = loop(m, r);
    l.start();
    await m.advance(10_000);
    l.resume();
    await m.advance(0);
    expect(r.starts).toEqual([0, 10_000]);
    const slow = manual();
    const rs = reads(slow, 1_000);
    const ls = loop(slow, rs);
    ls.start();
    await slow.advance(500);
    ls.resume();
    await slow.advance(5_000);
    expect(rs.most()).toBe(1);
    expect(rs.starts.length).toBeGreaterThanOrEqual(2);
  });

  it('a feed that flaps cannot make a read each time: the loop gap holds after the START of the last read', async () => {
    const m = manual();
    const r = reads(m);
    const l = loop(m, r);
    l.start();
    await m.settle();
    for (let second = 1; second <= 30; second += 1) {
      await m.advance(1_000);
      l.resume();
    }
    await m.advance(2_500);
    // 32.5 s of flapping: at most one read per 2.5 s (13) plus the first.
    expect(r.starts.length).toBeLessThanOrEqual(14);
    for (let at = 1; at < r.starts.length; at += 1)
      expect((r.starts[at] ?? 0) - (r.starts[at - 1] ?? 0)).toBeGreaterThanOrEqual(EVENT_GAP_MS);
  });

  it('a PARTIAL answer is read on after 5 s, with the feed connected', async () => {
    const m = manual();
    const starts: number[] = [];
    const answers = [readOk(true, true), readOk(true, false)];
    const l = new PacedLoop({
      fallbackMs: () => CONNECTED_FALLBACK_MS,
      read: async () => {
        starts.push(m.now());
        return answers.shift() ?? readOk(true, false);
      },
      clock: m.clock,
    });
    l.start();
    await m.settle();
    await m.advance(FAILED_RETRY_MS);
    expect(starts).toEqual([0, FAILED_RETRY_MS]);
    await m.advance(CONNECTED_FALLBACK_MS - 1);
    expect(starts).toHaveLength(2);
  });

  it('a hidden page reads nothing, hears nothing and holds no timer; shown again it reads once', async () => {
    const m = manual();
    let hidden = true;
    const listeners = new Set<() => void>();
    const visibility: Visibility = {
      hidden: () => hidden,
      onChange: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const r = reads(m);
    const l = new PacedLoop({ fallbackMs: () => 5_000, read: r.read, clock: m.clock, visibility });
    l.start();
    l.event();
    await m.advance(60_000);
    expect(r.starts).toEqual([]);
    expect(m.timers()).toBe(0);
    hidden = false;
    for (const listener of listeners) listener();
    await m.advance(0);
    expect(r.starts).toEqual([60_000]);
    // Hidden again in the middle of the wait: the timer goes, nothing is read until it is seen.
    hidden = true;
    for (const listener of listeners) listener();
    expect(m.timers()).toBe(0);
    await m.advance(60_000);
    expect(r.starts).toEqual([60_000]);
    l.stop();
    expect(listeners.size).toBe(0);
  });

  it('every distance is counted on the monotonic clock, never the wall clock', () => {
    const wall = Date.now();
    const first = realClock.now();
    expect(realClock.now()).toBeGreaterThanOrEqual(first);
    // A wall clock reads about 1.7 trillion milliseconds; the monotonic one starts at the process, far below.
    expect(first).toBeLessThan(wall);
  });

  it('events only make a page faster: a page with a running ferret keeps today wait, feed or no feed; the minute is for a quiet one', () => {
    const today = { runningMs: 5_000, idleMs: 30_000 };
    expect(restingWait({ running: true, connected: true, ...today })).toBe(5_000);
    expect(restingWait({ running: true, connected: false, ...today })).toBe(5_000);
    expect(restingWait({ running: false, connected: true, ...today })).toBe(CONNECTED_FALLBACK_MS);
    expect(restingWait({ running: false, connected: false, ...today })).toBe(30_000);
  });

  it('minGapMs: events however often keep a loop to one read in that gap (12 a minute for 5 s), and confirm reads count too', async () => {
    const m = manual();
    const r = reads(
      m,
      0,
      Array.from({ length: 400 }, () => false),
    );
    const l = new PacedLoop({
      read: r.read,
      fallbackMs: () => undefined,
      confirmUnchanged: true,
      minGapMs: 5_000,
      clock: m.clock,
    });
    l.listen();
    for (let at = 0; at < 24; at += 1) {
      l.event();
      await m.advance(EVENT_GAP_MS);
    }
    // 60 s of events every 2.5 s, none finding anything new: the first read, then one in 5 s at the most, the confirm included.
    expect(r.starts.length).toBeLessThanOrEqual(13);
    for (let n = 1; n < r.starts.length; n += 1) expect(r.starts[n]! - r.starts[n - 1]!).toBeGreaterThanOrEqual(5_000);
    expect(r.starts.length).toBeGreaterThan(6);
  });

  describe('confirmUnchanged: one more read after an event read that found nothing new', () => {
    const confirming = (m: ReturnType<typeof manual>, answers: boolean[]) => {
      const r = reads(m, 0, answers);
      const l = new PacedLoop({
        read: r.read,
        fallbackMs: () => undefined,
        confirmUnchanged: true,
        clock: m.clock,
      });
      l.listen();
      return { l, r };
    };

    it('reads again CONFIRM_MS after the event read when that read found nothing new, and stops there', async () => {
      const m = manual();
      const { l, r } = confirming(m, [false, false]);
      l.event();
      await m.advance(0);
      expect(r.starts).toEqual([0]);
      await m.advance(CONFIRM_MS - 1);
      expect(r.starts).toEqual([0]);
      await m.advance(1);
      expect(r.starts).toEqual([0, CONFIRM_MS]);
      // The confirm read found nothing either: that is the end of it, no timer, no read.
      await m.advance(120_000);
      expect(r.starts).toEqual([0, CONFIRM_MS]);
      expect(m.timers()).toBe(0);
    });

    it('does not read again when the event read found something new', async () => {
      const m = manual();
      const { l, r } = confirming(m, [true]);
      l.event();
      await m.advance(0);
      await m.advance(120_000);
      expect(r.starts).toEqual([0]);
      expect(m.timers()).toBe(0);
    });

    it('a confirm that finds the number asks again for nothing, and a new event starts the sequence again', async () => {
      const m = manual();
      const { l, r } = confirming(m, [false, true, false, false]);
      l.event();
      await m.advance(CONFIRM_MS);
      expect(r.starts).toEqual([0, CONFIRM_MS]);
      await m.advance(60_000);
      expect(r.starts).toEqual([0, CONFIRM_MS]);
      l.event();
      await m.advance(CONFIRM_MS);
      expect(r.starts.length).toBe(4);
    });

    it('an event that comes while the confirm waits replaces it with its own read (one read, not two)', async () => {
      const m = manual();
      const { l, r } = confirming(m, [false, true]);
      l.event();
      await m.advance(0);
      await m.advance(1_000);
      l.event();
      await m.advance(0);
      // The event read is due a gap after the first read started (2.5 s), before the confirm (3 s).
      await m.advance(EVENT_GAP_MS);
      expect(r.starts).toEqual([0, EVENT_GAP_MS]);
      await m.advance(10_000);
      expect(r.starts).toEqual([0, EVENT_GAP_MS]);
    });

    it('a failed or partial read is asked again by the failure rule, not the confirm', async () => {
      const m = manual();
      const starts: number[] = [];
      const l = new PacedLoop({
        read: async () => {
          starts.push(m.now());
          return starts.length === 1 ? readFailed : readOk(true, false);
        },
        fallbackMs: () => 60_000,
        confirmUnchanged: true,
        clock: m.clock,
      });
      l.listen();
      l.event();
      await m.advance(0);
      await m.advance(CONFIRM_MS + 100);
      expect(starts).toEqual([0]);
    });

    it('without the option nothing is added', async () => {
      const m = manual();
      const r = reads(m, 0, [false]);
      const l = new PacedLoop({ read: r.read, fallbackMs: () => undefined, clock: m.clock });
      l.listen();
      l.event();
      await m.advance(0);
      await m.advance(120_000);
      expect(r.starts).toEqual([0]);
    });
  });

  it('a listening loop reads nothing and holds no timer until an event comes, and after a read it holds none', async () => {
    const m = manual();
    const r = reads(m);
    const l = new PacedLoop({ fallbackMs: () => undefined, read: r.read, clock: m.clock });
    l.listen();
    await m.advance(120_000);
    expect(r.starts).toEqual([]);
    expect(m.timers()).toBe(0);
    l.event();
    await m.advance(0);
    expect(r.starts).toEqual([120_000]);
    await m.advance(120_000);
    expect(r.starts).toEqual([120_000]);
    expect(m.timers()).toBe(0);
  });
});
