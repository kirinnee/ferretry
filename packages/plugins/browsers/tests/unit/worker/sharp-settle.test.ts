import { describe, expect, it } from 'bun:test';
import {
  SharpSettle,
  SHARP_CONFIRM_MS,
  SHARP_ECHO_MS,
  SHARP_RECONCILE_MS,
  SHARP_RETURN_MS,
  SHARP_SETTLE_MS,
} from '../../../daemon/worker/sharp-settle.ts';

function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function rig(guarded = false, scale = 2, spacing = 0, crisp?: { on: boolean }) {
  let alive = true;
  const clock = { now: 1000 };
  const shots: ReturnType<typeof deferred>[] = [];
  const natives: ReturnType<typeof deferred>[] = [];
  const sends: Array<{ pixels: string; sharp: boolean; event?: string }> = [];
  const withheld: number[] = [];
  const timers = new Map<number, { work: () => void; wait: number; due: number }>();
  let serial = 0;
  const machine = new SharpSettle<string>({
    now: () => clock.now,
    alive: () => alive,
    guarded: () => guarded,
    scale: () => scale,
    spacing: () => spacing,
    ...(crisp === undefined ? {} : { crisp: () => crisp.on }),
    native: () => {
      const d = deferred();
      natives.push(d);
      return d.promise;
    },
    take: () => {
      const d = deferred();
      shots.push(d);
      return d.promise;
    },
    send: (pixels, sharp, event) => {
      sends.push({ pixels, sharp, event });
    },
    withheld: () => {
      withheld.push(1);
    },
    timers: {
      set: (work, wait) => {
        serial += 1;
        timers.set(serial, { work, wait, due: clock.now + wait });
        return serial;
      },
      clear: timer => {
        timers.delete(timer);
      },
    },
  });
  const subject = {
    arrived: (event: string, hash: string, stamp: unknown = clock.now / 1000) => machine.arrived(event, hash, stamp),
    touched: () => machine.touched(),
    changed: () => machine.changed(),
    documentChanged: () => machine.documentChanged(),
    stop: () => machine.stop(),
  };
  const flush = async () => {
    for (let n = 0; n < 5; n += 1) await Promise.resolve();
  };
  const fire = (wait: number) => {
    const timer = [...timers].find(([, value]) => value.wait === wait);
    if (!timer)
      throw new Error(
        `no ${String(wait)} ms timer; have ${JSON.stringify([...timers.values()].map(each => each.wait))}`,
      );
    timers.delete(timer[0]);
    clock.now += wait;
    timer[1].work();
  };
  /** Moves the clock forward, firing every timer that falls due on the way, in order. */
  const advance = (ms: number) => {
    const end = clock.now + ms;
    for (;;) {
      const next = [...timers].filter(([, value]) => value.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      timers.delete(next[0]);
      clock.now = Math.max(clock.now, next[1].due);
      next[1].work();
    }
    clock.now = end;
  };
  const native = async (pixels = 'A', stamp?: number) => {
    clock.now += 20;
    subject.arrived(pixels, pixels, stamp ?? clock.now / 1000);
    natives.at(-1)?.resolve(pixels);
    await flush();
  };
  const shot = async (pixels: string) => {
    shots.at(-1)?.resolve(pixels);
    await flush();
  };
  return {
    subject,
    clock,
    machine,
    shots,
    natives,
    sends,
    timers,
    withheld,
    flush,
    fire,
    advance,
    native,
    shot,
    die: () => {
      alive = false;
    },
  };
}

describe('one cast frame state machine', () => {
  it('sends motion natively, takes one sharp shot after quiet, confirms it once, then stops', async () => {
    // Arrange + Act
    const r = rig();
    await r.native('A');
    await r.native('B');
    expect(r.shots).toHaveLength(0);
    expect(r.timers.size).toBe(1);
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp B');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('sharp B');
    r.fire(SHARP_ECHO_MS);
    // Assert
    expect(r.sends.map(each => each.pixels)).toEqual(['A', 'B', 'sharp B']);
    expect(r.shots).toHaveLength(2);
    expect(r.timers.size).toBe(0);
  });

  it('waits two frames of the pace before it sharpens a page that moves slowly, never less than the quiet it always waited', async () => {
    // Arrange: frames 200 ms apart (a viewer that saves data), and 20 ms apart in the ordinary rig
    const slow = rig(false, 2, 200);
    await slow.native('A');
    await slow.native('B');
    // Act + Assert: not after 150 ms, which would be between two frames of a page that is still moving
    expect(() => slow.fire(SHARP_SETTLE_MS)).toThrow();
    slow.fire(400);
    await slow.shot('sharp B');
    expect(slow.shots).toHaveLength(1);
    const quick = rig(false, 2, 20);
    await quick.native('A');
    quick.fire(SHARP_SETTLE_MS);
    expect(quick.shots).toHaveLength(1);
  });

  it('reconciles A -> sharp B -> A even when the held native A equals the previous A', async () => {
    // Arrange
    const r = rig();
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    // Act: transient B was captured; Chrome's final event is the original A (an indistinguishable echo)
    r.subject.arrived('A', 'A');
    await r.shot('sharp B');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    // Assert: only SENT pictures owe a confirmation; the equal confirmation arms nothing
    expect(r.sends.map(each => each.pixels)).toEqual(['A', 'sharp B', 'sharp A']);
    expect(r.shots).toHaveLength(3);
    expect(r.timers.size).toBe(0);
  });

  it('holds only the last actual change, ignoring repeated echoes, and drains after the window', async () => {
    // Arrange
    const r = rig();
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    // Act: B followed by C, including its own echo
    r.subject.arrived('B', 'B');
    r.subject.arrived('C', 'C');
    r.subject.arrived('C', 'C');
    await r.shot('sharp A');
    expect(r.natives).toHaveLength(1);
    r.fire(SHARP_ECHO_MS);
    r.natives.at(-1)?.resolve('C');
    await r.flush();
    // Assert
    expect(r.sends.map(each => each.pixels)).toEqual(['A', 'sharp A', 'C']);
    expect(r.timers.size).toBe(1);
    r.fire(SHARP_SETTLE_MS);
    expect(r.shots).toHaveLength(2);
  });

  it('holds changes arriving after a shot but before its echo window ends', async () => {
    // Arrange
    const r = rig();
    await r.native();
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    // Act
    r.subject.arrived('B', 'B');
    r.fire(SHARP_ECHO_MS);
    r.natives.at(-1)?.resolve('B');
    await r.flush();
    // Assert
    expect(r.sends.at(-1)?.pixels).toBe('B');
    expect(r.timers.size).toBe(1);
  });

  for (const scale of [1, 2]) {
    it(`deduplicates guarded output and forgets native echoes at ${String(scale)}x`, async () => {
      // Arrange
      const r = rig(true, scale);
      r.subject.arrived('metadata only', 'hash A');
      // Act
      r.subject.arrived('metadata only', 'hash A');
      await r.shot('masked A');
      r.fire(SHARP_ECHO_MS);
      r.subject.arrived('metadata only', 'hash A');
      // Assert
      expect(r.natives).toHaveLength(0);
      expect(r.shots).toHaveLength(1);
      r.fire(SHARP_CONFIRM_MS);
      await r.shot('masked A');
      r.fire(SHARP_ECHO_MS);
      expect(r.sends.map(each => each.pixels)).toEqual(['masked A']);
      expect(r.timers.size).toBe(0);
      // Different native bytes require a shot even if their masked output is identical
      r.subject.arrived('metadata only', 'hash B');
      await r.shot('masked A');
      r.fire(SHARP_ECHO_MS);
      expect(r.shots).toHaveLength(3);
      expect(r.sends).toHaveLength(1);
      expect(r.timers.size).toBe(0);
    });
  }

  it('preserves a guarded final change inside a shot, followed by an identical echo', async () => {
    // Arrange
    const r = rig(true);
    r.subject.arrived('A', 'A');
    // Act
    r.subject.arrived('B', 'B');
    r.subject.arrived('B', 'B');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    await r.shot('masked B');
    r.fire(SHARP_ECHO_MS);
    // Assert
    expect(r.sends.map(each => each.pixels)).toEqual(['masked A', 'masked B']);
    expect(r.shots).toHaveLength(2);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('masked B');
    r.fire(SHARP_ECHO_MS);
    expect(r.timers.size).toBe(0);
  });

  it('keeps the last native event while its guard runs, never starting a second operation', async () => {
    // Arrange
    const r = rig();
    r.subject.arrived('A', 'A');
    // Act
    r.subject.arrived('B', 'B');
    r.subject.arrived('C', 'C');
    expect(r.natives).toHaveLength(1);
    r.natives[0]?.resolve('A');
    await r.flush();
    r.natives[1]?.resolve('C');
    await r.flush();
    // Assert
    expect(r.natives).toHaveLength(2);
    expect(r.sends.map(each => each.pixels)).toEqual(['A', 'C']);
  });

  for (const guarded of [false, true]) {
    it(`an input follows an ordered ${guarded ? 'guarded' : 'ordinary'} shot and always counts as change`, async () => {
      // Arrange
      const r = rig(guarded);
      r.subject.arrived('A', 'A');
      if (!guarded) {
        r.natives[0]?.resolve('A');
        await r.flush();
        r.fire(SHARP_SETTLE_MS);
      }
      // Act: same native hash, but the input counts; no second shot before the first finishes
      r.subject.touched();
      r.subject.changed();
      r.subject.arrived('A', 'A');
      expect(r.shots).toHaveLength(1);
      await r.shot('old');
      r.fire(SHARP_ECHO_MS);
      if (!guarded) {
        r.natives.at(-1)?.resolve('A');
        await r.flush();
        r.fire(SHARP_SETTLE_MS);
      }
      await r.shot('new');
      // Assert
      expect(r.shots).toHaveLength(2);
      expect(r.sends.some(each => each.pixels === 'old')).toBe(guarded);
      expect(r.sends.at(-1)?.pixels).toBe('new');
    });
  }

  it('schedules a sharp picture for an input with no native redraw, including during a shot', async () => {
    // Arrange
    const r = rig();
    r.subject.touched();
    r.subject.changed();
    r.fire(SHARP_SETTLE_MS);
    // Act
    r.subject.touched();
    r.subject.changed();
    await r.shot('old');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_SETTLE_MS);
    await r.shot('new');
    // Assert
    expect(r.sends.map(each => each.pixels)).toEqual(['new']);
  });

  it('does not start shots for ordinary 1x input or native frames', async () => {
    // Arrange + Act
    const r = rig(false, 1);
    await r.native();
    r.subject.touched();
    r.subject.changed();
    // Assert
    expect(r.shots).toHaveLength(0);
    expect(r.timers.size).toBe(0);
  });

  it('reports a withheld native or guarded frame; a refused ordinary sharp shot does not loop', async () => {
    for (const kind of ['native', 'guarded', 'sharp'] as const) {
      // Arrange
      const r = rig(kind === 'guarded');
      r.subject.arrived('A', 'A');
      if (kind === 'sharp') {
        r.natives[0]?.resolve('A');
        await r.flush();
        r.fire(SHARP_SETTLE_MS);
      }
      // Act
      (kind === 'native' ? r.natives[0] : r.shots[0])?.reject(new Error('withheld'));
      await r.flush();
      if (kind !== 'native') r.fire(SHARP_ECHO_MS);
      // Assert
      expect(r.withheld).toHaveLength(kind === 'sharp' ? 0 : 1);
      expect(r.timers.size).toBe(0);
    }
  });

  for (const end of ['stop', 'epoch'] as const) {
    for (const stage of ['native', 'settle', 'shot', 'echo', 'confirm'] as const) {
      it(`${end} discards held events, timers and late results during ${stage}`, async () => {
        // Arrange
        const r = rig();
        r.subject.arrived('A', 'A');
        if (stage !== 'native') {
          r.natives[0]?.resolve('A');
          await r.flush();
        }
        if (stage === 'shot' || stage === 'echo' || stage === 'confirm') r.fire(SHARP_SETTLE_MS);
        if (stage === 'echo' || stage === 'confirm') await r.shot('sharp A');
        if (stage === 'confirm') r.fire(SHARP_ECHO_MS);
        const before = r.sends.length;
        const callbacks = [...r.timers.values()];
        // Act
        if (end === 'stop') {
          r.subject.stop();
          r.subject.stop();
        } else r.die();
        r.subject.arrived('B', 'B');
        r.subject.touched();
        r.subject.changed();
        for (const timer of callbacks) timer.work();
        r.natives[0]?.resolve('late');
        r.shots[0]?.resolve('late');
        await r.flush();
        // Assert
        expect(r.sends).toHaveLength(before);
        if (end === 'stop') expect(r.timers.size).toBe(0);
      });
    }
  }

  it('does not overlap a shot when an input settle timer expires inside another shot', async () => {
    // Arrange
    const r = rig();
    await r.native();
    r.fire(SHARP_SETTLE_MS);
    // Act: input waits for the existing pixel turn; no new shot until it ends
    r.subject.touched();
    r.subject.changed();
    await r.shot('old');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_SETTLE_MS);
    await r.shot('new');
    // Assert
    expect(r.shots).toHaveLength(2);
    expect(r.sends.at(-1)?.pixels).toBe('new');
  });
  for (const guarded of [false, true]) {
    it(`discards the screenshot's two different redraws when the last one returns to the processed native event (${guarded ? 'guarded' : 'ordinary'})`, async () => {
      // Arrange
      const r = rig(guarded);
      r.subject.arrived('A', 'A');
      if (!guarded) {
        r.natives[0]?.resolve('A');
        await r.flush();
        r.fire(SHARP_SETTLE_MS);
      }
      // Act: a temporary screenshot redraw differs, but the LAST event is the original A
      r.subject.arrived('temporary', 'X');
      r.subject.arrived('A', 'A');
      await r.shot('sharp A');
      r.fire(SHARP_ECHO_MS);
      expect(r.shots).toHaveLength(1);
      r.fire(SHARP_CONFIRM_MS);
      r.subject.arrived('temporary', 'X');
      r.subject.arrived('A', 'A');
      await r.shot('sharp A');
      r.fire(SHARP_ECHO_MS);
      // Assert: a 60 ms late redraw alias cannot start a new chain
      r.subject.arrived('late temporary', 'X');
      r.subject.arrived('late A', 'A');
      expect(r.shots).toHaveLength(2);
      expect(r.timers.size).toBe(0);
      expect(r.sends.at(-1)?.pixels).toBe('sharp A');
    });
  }

  for (const scale of [1, 2]) {
    it(`confirms a guarded A -> B -> A at ${String(scale)}x even if its held native hash repeats A`, async () => {
      // Arrange
      const r = rig(true, scale);
      r.subject.arrived('A', 'A');
      // Act
      r.subject.arrived('A', 'A');
      await r.shot('masked B');
      r.fire(SHARP_ECHO_MS);
      r.fire(SHARP_CONFIRM_MS);
      await r.shot('masked A');
      r.fire(SHARP_ECHO_MS);
      r.fire(SHARP_CONFIRM_MS);
      await r.shot('masked A');
      r.fire(SHARP_ECHO_MS);
      // Assert
      expect(r.sends.map(each => each.pixels)).toEqual(['masked B', 'masked A']);
      expect(r.shots).toHaveLength(3);
      expect(r.timers.size).toBe(0);
    });
  }

  it('does not learn a real final change arriving inside an equal confirmation as an echo', async () => {
    // Arrange
    const r = rig(true);
    r.subject.arrived('A', 'A');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    // Act: B arrives after the exposure of A, but before its reply finishes
    r.subject.arrived('B', 'B');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    await r.shot('masked B');
    r.fire(SHARP_ECHO_MS);
    // Assert
    expect(r.sends.map(each => each.pixels)).toEqual(['masked A', 'masked B']);
    expect(r.shots).toHaveLength(3);
  });

  it('remembers at most four redraw hashes, and forgets their authority on real changes and inputs', async () => {
    // Arrange
    const r = rig(true);
    r.subject.arrived('A', 'A');
    for (const hash of ['B', 'C', 'D', 'E', 'A']) r.subject.arrived(hash, hash);
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    // Act: known late aliases do nothing; the fifth hash is a real change
    for (const hash of ['B', 'C', 'D']) r.subject.arrived(hash, hash);
    expect(r.shots).toHaveLength(2);
    r.subject.arrived('E', 'E');
    await r.shot('masked E');
    r.fire(SHARP_ECHO_MS);
    r.subject.arrived('B', 'B');
    await r.shot('masked B');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('masked B');
    r.fire(SHARP_ECHO_MS);
    r.subject.touched();
    r.subject.changed();
    // Assert: input itself requires a shot after aliases were validated
    expect(r.shots).toHaveLength(6);
  });
  it('recognizes late native redraws even when they replace a sharp image before its confirmation', async () => {
    // Arrange: both screenshot redraw events arrive after the 15 ms window
    const r = rig();
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    const renderedAt = r.clock.now / 1000;
    r.fire(SHARP_ECHO_MS);
    // Act: delivery is 60 ms late, but both native images were rendered by the preceding shot
    r.clock.now += 60;
    await r.native('redraw', renderedAt);
    await r.native('A', renderedAt + 0.001);
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    const before = r.natives.length;
    r.subject.arrived('redraw', 'redraw');
    r.subject.arrived('A', 'A');
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    // Assert: one equal screenshot validated the delayed redraws; no further native work or shots are scheduled
    expect(r.natives.length).toBe(before);
    expect(r.shots).toHaveLength(3);
    expect(r.timers.size).toBe(0);
  });
  it('learns fresh echoes after a masked input whose guarded output did not change', async () => {
    // Arrange
    const r = rig(true);
    r.subject.arrived('A', 'A');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    // Act: masked typing changes no shown pixels, but revokes the preceding echo authority
    r.subject.touched();
    r.subject.changed();
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    r.subject.arrived('late redraw', 'X');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    r.subject.arrived('A', 'A');
    r.subject.arrived('late redraw', 'X');
    // Assert
    expect(r.sends).toHaveLength(1);
    expect(r.shots).toHaveLength(4);
    expect(r.timers.size).toBe(0);
  });

  it('counts an input once when its following native redraw is unchanged', async () => {
    // Arrange
    const r = rig(true);
    r.subject.arrived('A', 'A');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    // Act
    r.subject.touched();
    r.subject.changed();
    r.subject.arrived('A', 'A');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    // Assert: the input itself caused the third shot; its echo cannot cause a fourth
    expect(r.shots).toHaveLength(3);
    expect(r.timers.size).toBe(0);
  });
  it('keeps the ordinary 1x path sending every event even when successive documents draw identical pixels', async () => {
    // Arrange + Act
    const r = rig(false, 1);
    await r.native('A');
    await r.native('A');
    // Assert
    expect(r.sends.map(each => each.pixels)).toEqual(['A', 'A']);
    expect(r.shots).toHaveLength(0);
  });

  it('a new document invalidates in-flight shots and the old native hash even when the pixels are identical', async () => {
    // Arrange
    const r = rig();
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    // Act: navigation is a document boundary, not an echo of an old screenshot
    r.subject.documentChanged();
    r.subject.arrived('A', 'A');
    await r.shot('old document');
    r.fire(SHARP_ECHO_MS);
    r.natives.at(-1)?.resolve('A');
    await r.flush();
    r.fire(SHARP_SETTLE_MS);
    await r.shot('new document');
    // Assert
    expect(r.sends.map(each => each.pixels)).toEqual(['A', 'A', 'new document']);
    expect(r.natives).toHaveLength(2);
    expect(r.sends.some(each => each.pixels === 'old document')).toBe(false);
  });
  it('does not learn an ordinary real A -> B -> A transition as a permanent echo of A', async () => {
    // Arrange
    const r = rig();
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    // Act: real motion returns to A, then later moves to B again
    await r.native('B');
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    const before = r.natives.length;
    r.subject.arrived('B', 'B');
    // Assert: a later real B must still be delivered
    expect(r.natives.length).toBe(before + 1);
  });

  for (const stamp of [undefined, NaN, Infinity, -1, 100000000000]) {
    it(`treats missing or odd render timestamps (${String(stamp)}) as real changes`, async () => {
      // Arrange
      const r = rig(true);
      r.subject.arrived('A', 'A');
      await r.shot('masked A');
      r.fire(SHARP_ECHO_MS);
      r.fire(SHARP_CONFIRM_MS);
      await r.shot('masked A');
      r.fire(SHARP_ECHO_MS);
      // Act: this bypasses the rig's default timestamp deliberately
      r.machine.arrived('A', 'A', stamp);
      // Assert
      expect(r.shots).toHaveLength(3);
    });
  }

  it('ignores a delayed old redraw but never a fresh event with the same learned hash', async () => {
    // Arrange
    const r = rig(true);
    r.subject.arrived('A', 'A');
    const oldStamp = r.clock.now / 1000;
    r.subject.arrived('redraw', 'X');
    r.subject.arrived('A', 'A');
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('masked A');
    r.fire(SHARP_ECHO_MS);
    // Act: same old render, delivered late, then the same hash rendered as a fresh real change
    r.clock.now += 5000;
    r.subject.arrived('delayed', 'X', oldStamp);
    expect(r.shots).toHaveLength(2);
    r.subject.arrived('fresh', 'X');
    // Assert
    expect(r.shots).toHaveLength(3);
  });

  it('keeps guarded pictures advancing under sustained input, while leaving the next input held', async () => {
    // Arrange
    const r = rig(true);
    r.subject.arrived('A', 'A');
    // Act: a queued input cannot invalidate the already-guarded earlier picture on every iteration
    for (let n = 0; n < 8; n++) {
      r.subject.touched();
      r.subject.changed();
      await r.shot(`masked ${String(n)}`);
      r.fire(SHARP_ECHO_MS);
    }
    // Assert: one shot at a time, one visible picture per turn, not starvation until typing stops
    expect(r.sends).toHaveLength(8);
    expect(r.shots).toHaveLength(9);
  });

  /** A still page whose first shot saw B for a moment: B is a redraw hash of the content A, validated by the equal confirmation. */
  async function learnedRedraw(guarded: boolean) {
    const r = rig(guarded);
    if (guarded) r.subject.arrived('A', 'A');
    else {
      await r.native('A');
      r.fire(SHARP_SETTLE_MS);
    }
    r.subject.arrived('B', 'B');
    r.subject.arrived('A', 'A');
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    return r;
  }

  for (const guarded of [false, true]) {
    const kind = guarded ? 'guarded' : 'ordinary';
    it(`shows a final ${kind} change that reuses a learned redraw hash inside an equal confirmation`, async () => {
      // Arrange
      const r = await learnedRedraw(guarded);
      // Act: the confirmation samples A, then the page moves to B for good while its window is open
      await r.shot('sharp A');
      r.subject.arrived('B', 'B');
      r.fire(SHARP_ECHO_MS);
      r.fire(SHARP_RETURN_MS);
      await r.shot('sharp B');
      r.fire(SHARP_ECHO_MS);
      r.fire(SHARP_CONFIRM_MS);
      await r.shot('sharp B');
      r.fire(SHARP_ECHO_MS);
      // Assert: B is shown, and the page is quiet again
      expect(r.sends.at(-1)).toEqual({ pixels: 'sharp B', sharp: true, event: undefined });
      expect(r.shots).toHaveLength(4);
      expect(r.timers.size).toBe(0);
    });
  }

  it('takes no extra shot when the redraw goes back, in the window or after it', async () => {
    // Arrange
    const r = await learnedRedraw(true);
    // Act
    await r.shot('sharp A');
    const renderedAt = r.clock.now / 1000;
    r.subject.arrived('B', 'B');
    r.fire(SHARP_ECHO_MS);
    r.subject.arrived('A', 'A', renderedAt);
    // Assert
    expect(r.shots).toHaveLength(2);
    expect(r.timers.size).toBe(0);
  });

  it('looks at most twice at redraws that never go back, and sends nothing for them', async () => {
    // Arrange
    const r = await learnedRedraw(true);
    await r.shot('sharp A');
    // Act: every shot leaves another learned hash behind as the last one
    for (const hash of ['B', 'A']) {
      r.subject.arrived(hash, hash);
      r.fire(SHARP_ECHO_MS);
      r.fire(SHARP_RETURN_MS);
      await r.shot('sharp A');
    }
    r.subject.arrived('B', 'B');
    r.fire(SHARP_ECHO_MS);
    // Assert
    expect(r.sends).toHaveLength(1);
    expect(r.shots).toHaveLength(4);
    expect(r.timers.size).toBe(0);
  });

  it('waits for the shot in progress before it looks at a redraw that did not go back', async () => {
    // Arrange: a late redraw X was shown, sharpened again, and its confirmation is still to come
    const r = rig();
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    const renderedAt = r.clock.now / 1000;
    r.fire(SHARP_ECHO_MS);
    r.subject.arrived('X', 'X', renderedAt);
    r.natives.at(-1)?.resolve('X');
    await r.flush();
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    // Act: A comes back late, and its time is up while the confirmation is being taken
    r.subject.arrived('A', 'A', renderedAt);
    r.fire(SHARP_CONFIRM_MS);
    r.fire(SHARP_RETURN_MS);
    expect(r.shots).toHaveLength(3);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_RETURN_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    // Assert: one look after the confirmation, nothing new to send, quiet
    expect(r.shots).toHaveLength(4);
    expect(r.sends.at(-1)?.pixels).toBe('sharp A');
    expect(r.timers.size).toBe(0);
  });

  it('lets an input replace the doubt', async () => {
    // Arrange
    const r = await learnedRedraw(true);
    await r.shot('sharp A');
    r.subject.arrived('B', 'B');
    r.fire(SHARP_ECHO_MS);
    // Act
    r.subject.touched();
    // Assert: its own change is the next shot
    expect(r.timers.size).toBe(0);
    r.subject.changed();
    expect(r.shots).toHaveLength(3);
  });

  it('drops the doubt with the cast', async () => {
    // Arrange
    const r = await learnedRedraw(true);
    await r.shot('sharp A');
    r.subject.arrived('B', 'B');
    r.fire(SHARP_ECHO_MS);
    // Act
    r.subject.stop();
    // Assert
    expect(r.timers.size).toBe(0);
    expect(r.shots).toHaveLength(2);
  });
});

describe("a slow machine composites a screenshot's redraw after the shot and its window ended", () => {
  /**
   * An idle page. Every shot of it is followed by the same two redraws, `late` ms after it ended: a temporary picture, then the native one.
   * Everything the machine waits for then happens, except its one-second confirmation. Returns how many shots it took to go quiet.
   */
  async function idle(guarded: boolean, late: number) {
    const r = rig(guarded, guarded ? 1 : 2);
    let resolved = 0;
    let heard = 0;
    r.subject.arrived('A', 'A');
    let quiet = false;
    for (let step = 0; step < 80 && !quiet; step += 1) {
      quiet = true;
      for (; heard < r.natives.length; heard += 1) {
        r.natives[heard]?.resolve(heard === 0 ? 'A' : r.natives.length % 2 === 0 ? 'A' : 'X');
        quiet = false;
      }
      await r.flush();
      for (; resolved < r.shots.length; resolved += 1) {
        // A page that never goes quiet takes a shot for every redraw of the last: stop the proof at forty.
        if (r.shots.length > 40) return { r, quiet: false };
        await r.shot('sharp A');
        r.fire(SHARP_ECHO_MS);
        r.clock.now += late;
        r.subject.arrived('X', 'X');
        r.clock.now += 10;
        r.subject.arrived('A', 'A');
        quiet = false;
      }
      const waits = [...r.timers.values()].map(each => each.wait).filter(each => each !== SHARP_CONFIRM_MS);
      if (waits.length > 0) {
        r.fire(Math.min(...waits));
        quiet = false;
      }
    }
    return { r, quiet };
  }

  for (const guarded of [true, false]) {
    for (const late of [40, 120, 400]) {
      it(`learns that a redraw rendered ${String(late)} ms after its shot is a redraw, so an idle ${guarded ? 'guarded' : 'ordinary'} page goes quiet`, async () => {
        // Arrange + Act
        const { r, quiet } = await idle(guarded, late);
        // Assert: it stops by itself, after a few shots, and only the first picture was ever sent sharp
        expect(quiet).toBe(true);
        expect(r.shots.length).toBeLessThanOrEqual(8);
        expect(r.sends.filter(each => each.sharp).length).toBeLessThanOrEqual(3);
      });
    }
  }
});

describe('shots that keep finding the same picture draw on ONE budget', () => {
  const WINDOW_MS = 30_000;

  /**
   * An idle page. Every shot of it is followed by a redraw (a temporary picture, then the native one). `late` is how long after the
   * shot the redraw is rendered, or null when it carries no usable render time.
   */
  async function churn(guarded: boolean, late: number | null) {
    const r = rig(guarded, guarded ? 1 : 2);
    const start = r.clock.now;
    const stamp = () => (late === null ? null : r.clock.now / 1000);
    let answered = 0;
    let heard = 0;
    r.subject.arrived('A', 'A', null);
    for (let step = 0; step < 4_000 && r.clock.now - start < WINDOW_MS; step += 1) {
      for (; heard < r.natives.length; heard += 1) r.natives[heard]?.resolve('A');
      await r.flush();
      for (; answered < r.shots.length; answered += 1) {
        await r.shot('sharp A');
        r.advance(SHARP_ECHO_MS + (late ?? 0));
        r.subject.arrived('X', 'X', stamp());
        r.subject.arrived('A', 'A', stamp());
      }
      r.advance(50);
      await r.flush();
    }
    return r;
  }

  /** A guarded page whose pictures all look the same to the guard: `n` different native frames, each shot finds the same masked picture (the first is new, the next three spend the budget). */
  async function spent(n = 4) {
    const r = rig(true, 1);
    let answered = 0;
    for (let k = 0; k < n; k += 1) {
      r.subject.arrived(`H${String(k)}`, `H${String(k)}`, null);
      r.advance(SHARP_SETTLE_MS * 2);
      for (; answered < r.shots.length; answered += 1) {
        await r.shot('masked');
        r.advance(SHARP_ECHO_MS);
      }
    }
    return {
      r,
      answer: async (pixels: string) => {
        for (; answered < r.shots.length; answered += 1) {
          await r.shot(pixels);
          r.advance(SHARP_ECHO_MS);
        }
      },
    };
  }

  for (const guarded of [true, false]) {
    for (const late of [null, 1_500]) {
      it(`takes a bounded number of shots of an idle ${guarded ? 'guarded' : 'ordinary 2x'} page whose redraws ${late === null ? 'carry no render time' : 'are rendered long after the shot'}`, async () => {
        const r = await churn(guarded, late);
        // Ordinary: the first picture, the budget (3 equal pictures) and the one reconciliation. Guarded: then at most one per rate window.
        expect(r.shots.length).toBeLessThanOrEqual(guarded ? 3 + WINDOW_MS / SHARP_RECONCILE_MS : 5);
      });
    }
  }

  it('lands a final guarded state that reuses an earlier native hash, once the budget is spent', async () => {
    // Arrange: the budget is spent, then progress (a different picture) and spent again on other hashes
    const { r, answer } = await spent();
    r.subject.arrived('Z0', 'Z0', null);
    r.advance(SHARP_RECONCILE_MS);
    await answer('masked NEW');
    for (const hash of ['Y0', 'Y1', 'Y2']) {
      r.subject.arrived(hash, hash, null);
      await answer('masked NEW');
    }
    const before = r.shots.length;
    // Act: the page settles on a state whose hash was seen before, but not as a picture the viewer shows now
    r.subject.arrived('H0', 'H0', null);
    r.advance(SHARP_RECONCILE_MS);
    await answer('masked H0');
    // Assert: a reconciliation ran and its picture reached the viewer
    expect(r.shots).toHaveLength(before + 1);
    expect(r.sends.at(-1)?.pixels).toBe('masked H0');
  });

  it('does not look again at a redraw of the picture it already verified, at any lateness', async () => {
    const { r } = await spent();
    const total = r.shots.length;
    for (const hash of ['H0', 'H1', 'H2', 'H3', 'H0']) {
      r.subject.arrived(hash, hash, r.clock.now / 1000);
      r.advance(SHARP_RECONCILE_MS * 3);
    }
    await r.flush();
    expect(r.shots).toHaveLength(total);
  });

  it('lands a sign-in page that updates its status in place after the last retry was spent on an equal picture, without an input', async () => {
    // Arrange: budget spent, then one more reconciliation that also found the same picture
    const { r, answer } = await spent();
    r.subject.arrived('Z0', 'Z0', null);
    r.advance(SHARP_RECONCILE_MS);
    await answer('masked');
    const total = r.shots.length;
    // Act: the status text changes in place, far later; nothing else happens
    r.advance(10_000);
    r.subject.arrived('S1', 'S1', r.clock.now / 1000);
    r.advance(SHARP_RECONCILE_MS);
    await answer('masked status');
    // Assert: the viewer got it inside the deadline
    expect(r.shots).toHaveLength(total + 1);
    expect(r.sends.at(-1)).toEqual({ pixels: 'masked status', sharp: true, event: undefined });
  });

  it('stops shooting when the changes stop, and spends at most one shot per window while they continue', async () => {
    // Arrange
    const { r, answer } = await spent();
    const before = r.shots.length;
    // Act: a guarded page changes every 50 ms for 30 s; each shot finds the same picture
    const start = r.clock.now;
    for (let n = 0; r.clock.now - start < WINDOW_MS; n += 1) {
      r.subject.arrived(`C${String(n)}`, `C${String(n)}`, r.clock.now / 1000);
      r.advance(50);
      await answer('masked');
    }
    // Assert: rate limited
    expect(r.shots.length - before).toBeLessThanOrEqual(WINDOW_MS / SHARP_RECONCILE_MS + 1);
    // The changes stop: at most the one coalesced shot already owed, then nothing
    r.advance(SHARP_RECONCILE_MS);
    await answer('masked');
    const quiet = r.shots.length;
    r.advance(30_000);
    await r.flush();
    expect(r.shots).toHaveLength(quiet);
  });

  it('is refilled by a capture whose pixels differ, never by a timestamp alone', async () => {
    const { r, answer } = await spent();
    r.subject.arrived('Z0', 'Z0', r.clock.now / 1000);
    r.advance(SHARP_RECONCILE_MS);
    // Progress: the reconciliation finds a different picture
    await answer('masked NEW');
    const total = r.shots.length;
    r.subject.arrived('H4', 'H4', r.clock.now / 1000);
    // Refilled: the next changed state is shot at once
    expect(r.shots).toHaveLength(total + 1);
  });

  it('starts again at once on an input once the budget is spent', async () => {
    const { r } = await spent();
    const total = r.shots.length;
    r.subject.touched();
    r.subject.changed();
    expect(r.shots).toHaveLength(total + 1);
  });

  it('keeps ONE pending guarded reconciliation with a fixed deadline while the page keeps changing', async () => {
    const { r, answer } = await spent();
    const before = r.shots.length;
    // Act: the page changes every 50 ms, far faster than the deadline
    for (let n = 0; n < SHARP_RECONCILE_MS / 50; n += 1) {
      r.subject.arrived(`M${String(n)}`, `M${String(n)}`);
      expect([...r.timers.values()].filter(each => each.wait === SHARP_RECONCILE_MS).length).toBeLessThanOrEqual(1);
      r.advance(50);
      if (r.shots.length > before) break;
    }
    // Assert: the shot ran inside the first deadline (the loop covers exactly one window), not after the changes stopped
    expect(r.shots.length).toBe(before + 1);
    await answer('masked M');
    expect(r.sends.at(-1)?.pixels).toBe('masked M');
  });

  it('keeps room for the most recently verified state: a full set followed only by screenshot redraws costs no more shots', async () => {
    // Arrange: nine different native states, one masked picture; the set holds eight
    const { r, answer } = await spent();
    for (let k = 4; k <= 8; k += 1) {
      r.subject.arrived(`H${String(k)}`, `H${String(k)}`, null);
      r.advance(SHARP_RECONCILE_MS);
      await answer('masked');
    }
    const before = r.shots.length;
    // Act: from now on the page is stable at H8 and only its screenshots disturb it (a redraw, then the stable state again)
    for (let n = 0; n < WINDOW_MS / SHARP_RECONCILE_MS; n += 1) {
      r.subject.arrived('X', 'X', null);
      r.subject.arrived('H8', 'H8', null);
      r.advance(SHARP_RECONCILE_MS + 100);
      await answer('masked');
    }
    // Assert: no further capture once the frames stopped being new
    expect(r.shots.length - before).toBeLessThanOrEqual(1);
  });

  it('verifies a native state only when no frame arrived while the screenshot was taken: B, back to A mid-capture, then B is final', async () => {
    // Arrange: the budget is spent and H0 is a verified state
    const { r, answer } = await spent();
    r.subject.arrived('B', 'B', null);
    r.advance(SHARP_RECONCILE_MS);
    // The reconciliation of B is in flight; the page goes back to A (H0) before it samples anything
    expect(r.shots).toHaveLength(5);
    r.subject.arrived('H0', 'H0', null);
    await r.shot('masked');
    r.advance(SHARP_ECHO_MS);
    r.advance(SHARP_RECONCILE_MS * 2);
    await r.flush();
    const before = r.shots.length;
    // Act: B becomes the final state, outside any capture
    r.subject.arrived('B', 'B', r.clock.now / 1000);
    r.advance(SHARP_RECONCILE_MS);
    await answer('masked B');
    // Assert: it was not taken for verified, so one more shot ran and the viewer got B
    expect(r.shots).toHaveLength(before + 1);
    expect(r.sends.at(-1)?.pixels).toBe('masked B');
  });

  it('goes quiet when every capture is straddled by its own redraw: A before, X during, A back right after', async () => {
    // Arrange: the budget is spent; A is a state no steady capture ever verified
    const { r } = await spent();
    let answered = r.shots.length;
    r.subject.arrived('A', 'A', r.clock.now / 1000);
    const before = r.shots.length;
    // Act: 30 s of the same still page; each capture is disturbed by its own redraw
    for (let n = 0; n < WINDOW_MS / SHARP_RECONCILE_MS; n += 1) {
      r.advance(SHARP_RECONCILE_MS);
      if (r.shots.length > answered) {
        r.subject.arrived('X', 'X', r.clock.now / 1000);
        await r.shot('masked');
        answered = r.shots.length;
        r.advance(SHARP_ECHO_MS);
        r.subject.arrived('A', 'A', r.clock.now / 1000);
      }
    }
    // Assert: the first look, then the return to the start state is credited
    expect(r.shots.length - before).toBeLessThanOrEqual(1);
  });

  it('takes at most 5 consecutive equal reconciliations of ANY fixed set of hashes, then only a hash never seen re-arms', async () => {
    // Arrange
    const { r } = await spent();
    let answered = r.shots.length;
    const before = r.shots.length;
    const set = Array.from({ length: 12 }, (_, k) => `S${String(k)}`);
    // Act: the page cycles through twelve states, every capture is disturbed by two of them mid-flight, and it ends elsewhere
    for (let n = 0; n < 40; n += 1) {
      for (const hash of set) {
        r.subject.arrived(hash, hash, null);
        r.advance(100);
      }
      r.advance(SHARP_RECONCILE_MS);
      if (r.shots.length > answered) {
        r.subject.arrived(set[(n * 5) % 12] ?? 'S0', set[(n * 5) % 12] ?? 'S0', null);
        r.subject.arrived(set[(n * 7 + 3) % 12] ?? 'S1', set[(n * 7 + 3) % 12] ?? 'S1', null);
        await r.shot('masked');
        answered = r.shots.length;
        r.advance(SHARP_ECHO_MS);
      }
    }
    // Assert: bounded however long it goes on
    expect(r.shots.length - before).toBeLessThanOrEqual(5);
    // A genuinely new final state still lands
    r.subject.arrived('FINAL', 'FINAL', r.clock.now / 1000);
    r.advance(SHARP_RECONCILE_MS);
    await r.shot('masked FINAL');
    expect(r.shots.length - before).toBeLessThanOrEqual(6);
    expect(r.sends.at(-1)?.pixels).toBe('masked FINAL');
  });

  it('starts the count again on an input or a new document', async () => {
    const { r } = await spent();
    let answered = r.shots.length;
    for (let n = 0; n < 8; n += 1) {
      r.subject.arrived(`Q${String(n)}`, `Q${String(n)}`, null);
      r.advance(SHARP_RECONCILE_MS);
      if (r.shots.length > answered) {
        await r.shot('masked');
        answered = r.shots.length;
        r.advance(SHARP_ECHO_MS);
      }
    }
    const spentOut = r.shots.length;
    r.subject.documentChanged();
    r.subject.arrived('N0', 'N0', null);
    r.advance(SHARP_RECONCILE_MS);
    expect(r.shots.length).toBeGreaterThan(spentOut);
  });
});

describe('a change that comes back after it was once mistaken for a redraw', () => {
  const SEEDS = 25;
  const SHOT_MS = 30;

  /**
   * The page is on A, quiet and confirmed. It passes through B so shortly that the shot of it finds A again, which teaches the machine that
   * B's native picture "is a redraw of A" and spends the budget. (Measured on a real Chrome on one core: 7 of 18 runs.)
   */
  async function learnedReal(guarded: boolean) {
    const r = rig(guarded, guarded ? 1 : 2);
    let answered = 0;
    let started = Number.NaN;
    let ended = Number.NaN;
    /** Lets time pass while the page shows `on`: every native frame is delivered, and every shot takes a while and finds that. */
    const live = async (on: string, until: number) => {
      while (r.clock.now < until) {
        r.natives.at(-1)?.resolve(`native ${on}`);
        await r.flush();
        if (answered < r.shots.length && Number.isNaN(started)) started = r.clock.now;
        if (r.clock.now - started >= SHOT_MS) {
          answered += 1;
          await r.shot(`sharp ${on}`);
          started = Number.NaN;
          ended = r.clock.now;
        }
        r.advance(1);
      }
      await r.flush();
    };
    r.subject.arrived('A', 'A');
    await live('A', r.clock.now + 1_500);
    expect(r.sends.at(-1)?.pixels).toBe('sharp A');
    // B is rendered inside the second after the last shot in which a frame may still be its redraw, and A just after that second
    await live('A', ended + 997);
    r.subject.arrived('B', 'B');
    const back = r.clock.now + 5;
    // Whatever is shot from here on finds the page back on A; A's own frame is delivered 60 ms after it was rendered
    await live('A', back + 60);
    r.subject.arrived('A', 'A', back / 1000);
    await live('A', r.clock.now + 3_000);
    expect(r.sends.at(-1)?.pixels).toBe('sharp A');
    return { r, live };
  }

  for (const guarded of [false, true]) {
    it(`shows a ${guarded ? 'guarded' : 'sharp'} picture of A -> B -> A -> B although B was learned as a redraw of A and the budget is spent`, async () => {
      // Arrange
      const { r, live } = await learnedReal(guarded);
      // Act: the real B, for good
      r.subject.arrived('B', 'B');
      await live('B', r.clock.now + 5_000);
      // Assert: the viewer is left on it, sharp, and the page is quiet
      expect(r.sends.at(-1)).toEqual({ pixels: 'sharp B', sharp: true, event: undefined });
      expect(r.timers.size).toBe(0);
    });
  }

  it('sends the sharp picture again, without a shot, when late redraws leave an idle page soft and the budget is spent', async () => {
    // Arrange: A was found by two undisturbed shots, and by one more after a late redraw
    const r = rig();
    await r.native('A');
    r.fire(SHARP_SETTLE_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('sharp A');
    r.fire(SHARP_ECHO_MS);
    for (let n = 0; n < 2; n += 1) {
      r.clock.now += 1_500;
      await r.native('X');
      await r.native('A');
      r.fire(SHARP_SETTLE_MS);
      await r.shot('sharp A');
      r.fire(SHARP_ECHO_MS);
    }
    r.advance(SHARP_CONFIRM_MS);
    expect(r.shots).toHaveLength(4);
    // Act: the last of those shots is redrawn late as well
    await r.native('X');
    await r.native('A');
    expect(r.sends.at(-1)?.sharp).toBe(false);
    r.advance(10_000);
    // Assert: sharp, for no shot, and quiet
    expect(r.sends.at(-1)).toEqual({ pixels: 'sharp A', sharp: true, event: undefined });
    expect(r.shots).toHaveLength(4);
    expect(r.timers.size).toBe(0);
  });

  it('shoots ever more rarely a page that answers every shot with a native picture never seen, and still sharpens its next change', async () => {
    // Arrange
    const r = rig();
    let answered = 0;
    let heard = 0;
    const live = async (on: string, ms: number) => {
      for (const end = r.clock.now + ms; r.clock.now < end; r.advance(10)) {
        for (; heard < r.natives.length; heard += 1) r.natives[heard]?.resolve('soft');
        await r.flush();
        for (; answered < r.shots.length; answered += 1) {
          await r.shot(`sharp ${on}`);
          r.advance(SHARP_ECHO_MS * 2);
          r.subject.arrived('X', `${on} ${String(answered)}`, null);
        }
      }
    };
    r.subject.arrived('A', 'A');
    // Act
    await live('A', 30_000);
    const early = r.shots.length;
    await live('A', 300_000);
    // Assert: 14 in the first half minute, then fewer than one in ten seconds
    expect(early).toBeLessThanOrEqual(16);
    expect(r.shots.length - early).toBeLessThan(30);
    r.subject.arrived('B', 'B', null);
    await live('B', 60_000);
    expect(r.sends.filter(each => each.sharp).at(-1)?.pixels).toBe('sharp B');
  });

  for (const guarded of [false, true]) {
    it(`learns the redraws of a Chrome that stamps every frame a little ahead, so an idle ${guarded ? 'guarded' : 'ordinary'} page ends sharp after a few shots and never flickers`, async () => {
      // Arrange: Chrome 156 stamps a frame with the moment it is meant to be displayed, 9 to 12 ms after it is here
      const r = rig(guarded, guarded ? 1 : 2);
      let answered = 0;
      let heard = 0;
      const ahead = () => (r.clock.now + 11) / 1000;
      r.subject.arrived('A', 'A', ahead());
      // Act: every shot is redrawn, first by a temporary picture inside it, then 5 ms after it by the one before
      for (const end = r.clock.now + 5_000; r.clock.now < end; r.advance(1)) {
        for (; heard < r.natives.length; heard += 1) r.natives[heard]?.resolve('native A');
        await r.flush();
        for (; answered < r.shots.length; answered += 1) {
          r.advance(40);
          r.subject.arrived('X', 'X', ahead());
          await r.shot('sharp A');
          r.advance(5);
          r.subject.arrived('A', 'A', ahead());
        }
      }
      // Assert: the picture and its confirmation, nothing else
      expect(r.sends.filter(each => !each.sharp)).toHaveLength(guarded ? 0 : 1);
      expect(r.sends.at(-1)?.pixels).toBe('sharp A');
      expect(r.shots).toHaveLength(2);
      expect(r.timers.size).toBe(0);
    });
  }

  for (const [late, what] of [
    [5, 'inside the window of the shot'],
    [17, 'just after the window of the shot'],
  ] as const) {
    it(`ends sharp and quiet on a machine that answers every shot with a new native picture, ${what}, and still shows the next change at once`, async () => {
      // Arrange: measured on GitHub's runner: sharp, soft 17 ms later, sharp, soft ... until the budget was spent, and soft for good
      const r = rig();
      let answered = 0;
      let heard = 0;
      const live = async (on: string, ms: number) => {
        for (const end = r.clock.now + ms; r.clock.now < end; r.advance(1)) {
          for (; heard < r.natives.length; heard += 1) r.natives[heard]?.resolve(`native ${on}`);
          await r.flush();
          for (; answered < r.shots.length; answered += 1) {
            await r.shot(`sharp ${on}`);
            r.advance(late);
            r.subject.arrived('redraw', `${on} after shot ${String(answered)}`);
          }
        }
        await r.flush();
      };
      r.subject.arrived('A', 'A');
      // Act
      await live('A', 5_000);
      // Assert: sharp, few shots, no flicker, nothing left to do
      expect(r.sends.at(-1)?.pixels).toBe('sharp A');
      expect(r.sends.filter(each => !each.sharp).length).toBeLessThanOrEqual(3);
      expect(r.shots.length).toBeLessThanOrEqual(6);
      expect(r.timers.size).toBe(0);
      const before = r.sends.length;
      r.subject.arrived('B', 'B');
      await live('B', 5_000);
      expect(r.sends[before]?.pixels).toBe('native B');
      expect(r.sends.at(-1)?.pixels).toBe('sharp B');
      expect(r.timers.size).toBe(0);
    });
  }

  /**
   * A whole page, simulated from a seed: it moves between three pictures at uneven times, and this machine is slow by a factor. A shot sees
   * what the page shows half way through it and makes a redraw (which goes back to the native picture before it, or with `fresh` is a new one
   * every time and stays); every frame is rendered, crosses to the machine and is guarded late.
   */
  async function simulate(seed: number, guarded: boolean, fresh: boolean, pauses: readonly number[]) {
    let state = seed;
    const random = () => {
      state = (state * 48_271) % 2_147_483_647;
      return state / 2_147_483_647;
    };
    const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)] as T;
    for (let n = 0; n < 5; n += 1) random();
    const slow = pick([0, 1, 3, 8]);
    const ahead = pick([0, 11]);
    const r = rig(guarded, guarded ? 1 : 2);
    const due: Array<{ at: number; work: () => void }> = [];
    const later = (ms: number, work: () => void) => due.push({ at: r.clock.now + ms, work });
    let page = '';
    let wire = 0;
    const render = (picture: string, lag: number) =>
      later(lag, () => {
        const stamp = (r.clock.now + ahead) / 1000;
        // Frames stay in order on their way here
        wire = Math.max(wire + 0.1, r.clock.now + random() * 20 * (1 + slow / 2));
        later(wire - r.clock.now, () => r.subject.arrived(picture, picture, stamp));
      });
    let heard = 0;
    let shot = 0;
    const live = async (ms: number) => {
      for (const end = r.clock.now + ms; r.clock.now < end; r.advance(1)) {
        for (const each of due.filter(one => one.at <= r.clock.now).sort((a, b) => a.at - b.at)) {
          due.splice(due.indexOf(each), 1);
          each.work();
        }
        for (; heard < r.natives.length; heard += 1) {
          const answer = r.natives[heard];
          later(random() * 10 * (1 + slow), () => answer?.resolve('soft'));
        }
        for (; shot < r.shots.length; shot += 1) {
          const answer = r.shots[shot];
          later(5 + random() * 30 * (1 + slow), () => {
            const seen = page;
            const lag = random() * 40 * slow;
            render(fresh ? `redraw ${String(r.shots.length)} of ${seen}` : `redraw of ${seen}`, lag);
            if (!fresh) later(lag + 5, () => render(page, 0));
            later(5 + random() * 30 * (1 + slow), () => answer?.resolve(`sharp ${seen}`));
          });
        }
        await r.flush();
      }
    };
    for (let n = 0; n < 7; n += 1) {
      page = pick(['A', 'B', 'C'].filter(each => each !== page));
      render(page, random() * 16);
      await live(pick(pauses) * (0.8 + random() * 0.4));
    }
    await live(12_000);
    const settled = r.shots.length;
    await live(6_000);
    return { left: r.sends.at(-1)?.pixels, right: `sharp ${page}`, more: r.shots.length - settled };
  }

  // An ordinary page may change at any time, also several times inside one shot. For a guarded page, whose native pictures nobody may look
  // at, changes inside one shot that end where the shot began cannot be told from its redraw: those are left out.
  for (const [guarded, fresh, pauses] of [
    [false, false, [30, 60, 90, 160, 200, 400, 1_200, 2_500]],
    [false, true, [700, 1_200, 2_500]],
    [true, false, [700, 1_200, 2_500]],
  ] as const) {
    it(`leaves the viewer of any ${guarded ? 'guarded' : 'ordinary'} page ${fresh ? 'whose every shot is redrawn anew ' : ''}on its last picture, sharp, and then takes no more shots`, async () => {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const { left, right, more } = await simulate(seed, guarded, fresh, pauses);
        expect({ seed, left, more }).toEqual({ seed, left: right, more: 0 });
      }
    });
  }
});

describe('crisp pictures while the page moves', () => {
  /** A change Chrome draws, and the crisp shot of it. */
  const moved = async (r: ReturnType<typeof rig>, native: string, pixels: string) => {
    r.clock.now += 100;
    r.subject.arrived(native, native);
    await r.shot(pixels);
    r.fire(SHARP_ECHO_MS);
  };

  it('are shot for every change, with no soft one between, and the last is confirmed once', async () => {
    const r = rig(false, 2, 0, { on: true });
    await moved(r, 'A', 'crisp-A');
    await moved(r, 'B', 'crisp-B');
    expect(r.natives).toHaveLength(0);
    expect(r.sends.map(each => [each.pixels, each.sharp])).toEqual([
      ['crisp-A', true],
      ['crisp-B', true],
    ]);
    r.fire(SHARP_CONFIRM_MS);
    await r.shot('crisp-B');
    r.advance(60_000);
    expect(r.shots).toHaveLength(3);
    expect(r.sends).toHaveLength(2);
  });

  it('are not taken at one pixel per pixel, nor while the wish is not there; the wish counts from the next change', async () => {
    const plain = rig(false, 1, 0, { on: true });
    await plain.native('A');
    expect([plain.shots.length, plain.sends.length]).toEqual([0, 1]);
    const wish = { on: false };
    const r = rig(false, 2, 0, wish);
    await r.native('A');
    expect([r.shots.length, r.sends.length]).toEqual([0, 1]);
    wish.on = true;
    await moved(r, 'B', 'crisp-B');
    expect(r.sends.at(-1)).toEqual({ pixels: 'crisp-B', sharp: true, event: undefined });
  });

  it('are still sent when a person scrolls during the shot: an input for every picture never holds them all back', async () => {
    const r = rig(false, 2, 0, { on: true });
    r.clock.now += 20;
    r.subject.arrived('A', 'A');
    r.subject.touched();
    await r.shot('crisp-A');
    expect(r.sends.map(each => each.pixels)).toEqual(['crisp-A']);
  });

  it('never show the document before: a shot that crosses a new one is dropped', async () => {
    const r = rig(false, 2, 0, { on: true });
    r.clock.now += 20;
    r.subject.arrived('A', 'A');
    r.subject.documentChanged();
    await r.shot('crisp-A');
    expect(r.sends).toHaveLength(0);
  });

  it('never show the document before: a refused shot that crosses a new one sends nothing, and the next change is shot again', async () => {
    const r = rig(false, 2, 0, { on: true });
    r.clock.now += 20;
    r.subject.arrived('A', 'A');
    r.subject.documentChanged();
    r.shots.at(-1)?.reject(new Error('the page went away'));
    await r.flush();
    r.advance(SHARP_ECHO_MS);
    expect([r.natives.length, r.sends.length, r.withheld.length]).toEqual([0, 0, 0]);
    await moved(r, 'B', 'crisp-B');
    expect(r.sends.map(each => each.pixels)).toEqual(['crisp-B']);
  });

  it('give way to the picture Chrome drew when a shot is refused, once, and are tried again with the next change', async () => {
    const r = rig(false, 2, 0, { on: true });
    r.clock.now += 20;
    r.subject.arrived('A', 'A');
    r.shots.at(-1)?.reject(new Error('a write is in flight'));
    await r.flush();
    r.fire(SHARP_ECHO_MS);
    r.natives.at(-1)?.resolve('A');
    await r.flush();
    expect(r.sends).toEqual([{ pixels: 'A', sharp: false, event: 'A' }]);
    expect(r.withheld).toHaveLength(0);
    await moved(r, 'B', 'crisp-B');
    expect(r.sends.at(-1)?.pixels).toBe('crisp-B');
  });

  it('a refused shot gives way to the newest change that came meanwhile, not to its own', async () => {
    const r = rig(false, 2, 0, { on: true });
    r.clock.now += 20;
    r.subject.arrived('A', 'A');
    r.clock.now += 20;
    r.subject.arrived('B', 'B');
    r.shots.at(-1)?.reject(new Error('a write is in flight'));
    await r.flush();
    r.fire(SHARP_ECHO_MS);
    r.natives.at(-1)?.resolve('B');
    await r.flush();
    expect(r.sends).toEqual([{ pixels: 'B', sharp: false, event: 'B' }]);
  });

  it('end on a page whose every shot looks the same: it goes back to the pictures Chrome draws, and then goes quiet', async () => {
    const r = rig(false, 2, 0, { on: true });
    for (let n = 0; n < 8; n += 1) {
      r.clock.now += 2_000;
      r.subject.arrived(`redraw-${String(n)}`, `redraw-${String(n)}`);
      r.shots.at(-1)?.resolve('same');
      r.natives.at(-1)?.resolve(`redraw-${String(n)}`);
      await r.flush();
      r.advance(SHARP_ECHO_MS);
      await r.flush();
    }
    expect(r.natives.length).toBeGreaterThan(0);
    expect(r.shots.length).toBeLessThan(8);
  });
});
