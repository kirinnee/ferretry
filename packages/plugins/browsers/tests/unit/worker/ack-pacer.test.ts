/** Chrome's frame acknowledgement is held to the cast's pace, minus the time Chrome itself takes to hand over the next frame. */
import { describe, expect, it } from 'bun:test';
import { AckPacer, castMsParam, MAX_CAST_MS } from '../../../daemon/worker/ack-pacer.ts';

function rig(startPace = 200) {
  const clock = { now: 1_000, pace: startPace };
  const acked: { readonly sessionId: number; readonly at: number }[] = [];
  const timers = new Map<number, { work: () => void; due: number }>();
  let serial = 0;
  const pacer = new AckPacer({
    now: () => clock.now,
    timers: {
      set: (work, wait) => {
        serial += 1;
        timers.set(serial, { work, due: clock.now + wait });
        return serial;
      },
      clear: timer => {
        timers.delete(timer);
      },
    },
    send: sessionId => void acked.push({ sessionId, at: clock.now }),
    castMs: () => clock.pace,
  });
  /** Moves the clock, running every timer that falls due on the way. */
  const advance = (ms: number) => {
    const end = clock.now + ms;
    for (;;) {
      const next = [...timers].filter(([, value]) => value.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (next === undefined) break;
      timers.delete(next[0]);
      clock.now = Math.max(clock.now, next[1].due);
      next[1].work();
    }
    clock.now = end;
  };
  return { pacer, clock, acked, timers, advance };
}

describe('the frame acknowledgement pace', () => {
  it('acknowledges the first frame at once, and each next one a whole pace after, less what Chrome took', () => {
    const r = rig(200);
    r.pacer.arrived(1);
    expect(r.acked).toEqual([{ sessionId: 1, at: 1_000 }]);
    // Chrome hands over the next one 20 ms after the acknowledgement
    r.advance(20);
    r.pacer.arrived(2);
    expect(r.acked).toHaveLength(1);
    r.advance(200);
    // a pace of 200 ms, less the 20 ms Chrome took: due 180 ms after the first
    expect(r.acked.map(each => each.at)).toEqual([1_000, 1_180]);
    // the next one arrives 60 ms after that acknowledgement: the measure is now (20 + 60) / 2 = 40, so the gap is 160
    r.advance(20);
    r.pacer.arrived(3);
    r.advance(200);
    expect(r.acked.map(each => each.at)).toEqual([1_000, 1_180, 1_340]);
  });

  it('smooths what Chrome took over rounds, so one slow frame does not set the next ten', () => {
    const r = rig(200);
    r.pacer.arrived(1);
    r.advance(100);
    r.pacer.arrived(2);
    // latency measured 100 ms: the gap is 100, which has passed, so it goes at once
    expect(r.acked.map(each => each.at)).toEqual([1_000, 1_100]);
    r.advance(20);
    r.pacer.arrived(3);
    // now 20 more: (100 + 20) / 2 = 60 ms of latency, so the gap is 140
    r.advance(200);
    expect(r.acked.map(each => each.at)).toEqual([1_000, 1_100, 1_240]);
  });

  it('keeps frames that arrive together in order, one acknowledgement a gap, and measures nothing from them', () => {
    const r = rig(100);
    r.pacer.arrived(1);
    r.pacer.arrived(2);
    r.pacer.arrived(3);
    expect(r.acked).toHaveLength(1);
    r.advance(300);
    expect(r.acked.map(each => [each.sessionId, each.at])).toEqual([
      [1, 1_000],
      [2, 1_100],
      [3, 1_200],
    ]);
  });

  it('acknowledges everything at once while no pace is asked for, and everything that waits when the pace is taken back', () => {
    const none = rig(0);
    none.pacer.arrived(1);
    none.pacer.arrived(2);
    expect(none.acked).toHaveLength(2);
    const r = rig(500);
    r.pacer.arrived(1);
    r.pacer.arrived(2);
    r.pacer.arrived(3);
    expect(r.acked).toHaveLength(1);
    r.clock.pace = 0;
    r.pacer.changed();
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2, 3]);
    expect(r.timers.size).toBe(0);
  });

  it('looks again at what waits when the pace changes to another, and has nothing to look at when nothing waits', () => {
    const r = rig(500);
    r.pacer.changed();
    r.pacer.arrived(1);
    r.advance(20);
    r.pacer.arrived(2);
    r.clock.pace = 100;
    r.pacer.changed();
    r.advance(100);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2]);
  });

  it('acknowledges what waits when it ends, so Chrome is never left holding a frame, and sends nothing for what comes after', () => {
    const r = rig(500);
    r.pacer.arrived(1);
    r.pacer.arrived(2);
    r.pacer.arrived(3);
    expect(r.acked.map(each => each.sessionId)).toEqual([1]);
    r.pacer.end();
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2, 3]);
    expect(r.timers.size).toBe(0);
    r.advance(2_000);
    r.pacer.arrived(4);
    r.pacer.changed();
    r.pacer.end();
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2, 3]);
  });

  it('goes to a quicker pace at once: the first new picture does not wait out the old wait', () => {
    // Arrange: a pace of 2 a second, a frame waiting, 100 ms since the last acknowledgement
    const r = rig(500);
    r.pacer.arrived(1);
    r.advance(100);
    r.pacer.arrived(2);
    expect(r.acked).toHaveLength(1);
    // Act: the viewer wants 30 a second
    r.clock.pace = 33;
    r.pacer.changed();
    // Assert: more than 33 ms have passed since the last acknowledgement, so it goes now
    expect(r.acked.map(each => each.at)).toEqual([1_000, 1_100]);
    expect(r.timers.size).toBe(0);
  });

  it('is late, not lost, when the timer is slow: an overdue acknowledgement goes at the next look, and the next gap counts from then', () => {
    const r = rig(100);
    r.pacer.arrived(1);
    r.advance(10);
    r.pacer.arrived(2);
    // the machine is slow: the timer that was due at 1,100 runs at 1,400
    r.advance(390);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2]);
    expect(r.acked[1]?.at).toBeGreaterThanOrEqual(1_090);
    r.pacer.arrived(3);
    r.advance(200);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2, 3]);
  });
});

describe('what the clock and a still page do to the pace', () => {
  it('counts no more than one pace as the time Chrome took, so a page that stood still for a minute does not leave the next pictures unheld', () => {
    const r = rig(200);
    r.pacer.arrived(1);
    r.advance(60_000);
    r.pacer.arrived(2);
    r.advance(0);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2]);
    // the next picture arrives 20 ms later: the measure is (200 + 20) / 2 = 110, the gap 90, so it is HELD (with a measure of a minute it would go at once)
    r.advance(20);
    r.pacer.arrived(3);
    r.pacer.arrived(4);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2]);
    r.advance(200);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2, 3, 4]);
  });

  it('goes on after one gap when the clock was set back, not after the whole step', () => {
    const r = rig(200);
    r.pacer.arrived(1);
    r.advance(10);
    r.pacer.arrived(2);
    // the clock is set back ten seconds while the second waits
    r.clock.now -= 10_000;
    r.pacer.changed();
    // one gap later, and not fifty, the picture is acknowledged
    r.advance(250);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2]);
    r.pacer.arrived(3);
    r.advance(250);
    expect(r.acked.map(each => each.sessionId)).toEqual([1, 2, 3]);
  });
});

describe('the pace a request names', () => {
  it('is a number from 0 to a second, and nothing else is a pace', () => {
    expect([castMsParam(0), castMsParam(33.5), castMsParam(MAX_CAST_MS)]).toEqual([0, 33.5, 1_000]);
    for (const bad of [-1, MAX_CAST_MS + 1, Number.NaN, Number.POSITIVE_INFINITY, '66', undefined, null, {}])
      expect(() => castMsParam(bad)).toThrow('castMs must be a number from 0 to 1000');
  });
});
