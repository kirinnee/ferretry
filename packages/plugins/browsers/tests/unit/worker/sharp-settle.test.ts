import { describe, expect, it } from 'bun:test';
import {
  SharpSettle,
  SHARP_CONFIRM_MS,
  SHARP_ECHO_MS,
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

function rig(guarded = false, scale = 2) {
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

  it('waits longer and longer between shots that keep finding the page unchanged, up to a cap, when its redraws carry no usable time', async () => {
    // Arrange: a redraw with no render time is always a change to look at
    const r = rig(true, 1);
    r.subject.arrived('A', 'A', null);
    let answered = 0;
    const answer = async () => {
      while (answered < r.shots.length) {
        answered += 1;
        await r.shot('masked A');
        r.fire(SHARP_ECHO_MS);
      }
    };
    await answer();
    // Act + Assert: two shots at once, then each one waits twice as long as the one before
    const waits: Array<number | 'now'> = [];
    for (let n = 0; n < 8; n += 1) {
      const before = r.shots.length;
      r.subject.arrived(`B${String(n)}`, `B${String(n)}`, null);
      if (r.shots.length > before) waits.push('now');
      else {
        const wait = Math.max(
          ...[...r.timers.values()].map(each => each.wait).filter(each => each !== SHARP_CONFIRM_MS),
        );
        waits.push(wait);
        r.fire(wait);
      }
      await answer();
    }
    expect(waits).toEqual(['now', 'now', 150, 300, 600, 1_200, 2_400, 4_000]);
  });

  it('starts again at once when an input arrives', async () => {
    // Arrange: a page already in backoff
    const r = rig(true, 1);
    r.subject.arrived('A', 'A', null);
    let answered = 0;
    const answer = async () => {
      while (answered < r.shots.length) {
        answered += 1;
        await r.shot('masked A');
        r.fire(SHARP_ECHO_MS);
      }
    };
    await answer();
    for (let n = 0; n < 3; n += 1) {
      r.subject.arrived(`B${String(n)}`, `B${String(n)}`, null);
      for (const wait of [...r.timers.values()].map(each => each.wait).filter(each => each !== SHARP_CONFIRM_MS))
        r.fire(wait);
      await answer();
    }
    // Act
    r.subject.touched();
    r.subject.changed();
    // Assert
    expect(r.shots).toHaveLength(answered + 1);
  });
});

describe('a page whose redraws cannot be told from changes costs a bounded number of shots', () => {
  const BUDGET_WINDOW_MS = 30_000;

  /** Answers every open shot with the same picture, then lets its redraw (a temporary picture, then the native one) arrive with no render time. */
  async function churn(guarded: boolean) {
    const r = rig(guarded, guarded ? 1 : 2);
    const start = r.clock.now;
    let answered = 0;
    let heard = 0;
    r.subject.arrived('A', 'A', null);
    for (let step = 0; step < 4_000 && r.clock.now - start < BUDGET_WINDOW_MS; step += 1) {
      for (; heard < r.natives.length; heard += 1)
        r.natives[heard]?.resolve(heard === 0 ? 'A' : heard % 2 === 1 ? 'X' : 'A');
      await r.flush();
      for (; answered < r.shots.length; answered += 1) {
        await r.shot('sharp A');
        r.advance(SHARP_ECHO_MS);
        r.subject.arrived('X', 'X', null);
        r.subject.arrived('A', 'A', null);
      }
      r.advance(50);
      await r.flush();
    }
    return r;
  }

  it('stops taking shots of an idle guarded page whose every redraw looks like a change', async () => {
    const r = await churn(true);
    expect(r.shots.length).toBeLessThanOrEqual(4);
  });

  it('stops taking shots of an idle ordinary 2x page whose every redraw looks like a change', async () => {
    const r = await churn(false);
    expect(r.shots.length).toBeLessThanOrEqual(5);
  });

  it('takes a shot again for a picture it has not seen, and again for an input, once it has stopped', async () => {
    // Arrange
    const r = await churn(true);
    const quiet = r.shots.length;
    // Act + Assert: a redraw it already knows changes nothing
    r.subject.arrived('X', 'X', null);
    r.advance(5_000);
    await r.flush();
    expect(r.shots).toHaveLength(quiet);
    // A picture it has never seen is a change to look at
    r.subject.arrived('NEW', 'NEW', null);
    r.advance(5_000);
    await r.flush();
    expect(r.shots.length).toBeGreaterThan(quiet);
    // An input starts over at once
    await r.shot('sharp A');
    r.advance(SHARP_ECHO_MS);
    const looked = r.shots.length;
    r.subject.touched();
    r.subject.changed();
    expect(r.shots).toHaveLength(looked + 1);
  });

  it('treats a frame with a usable render time as a real change even when its picture was seen, once it has stopped', async () => {
    // Arrange
    const r = await churn(false);
    const quiet = r.natives.length;
    // Act: X is a picture seen of this page, but this frame says when it was rendered, outside every shot of ours
    r.clock.now += 5_000;
    r.subject.arrived('X', 'X', r.clock.now / 1000);
    // Assert: it is shown natively and sharpened again
    expect(r.natives).toHaveLength(quiet + 1);
    r.natives.at(-1)?.resolve('X');
    await r.flush();
    expect([...r.timers.values()].some(each => each.wait === SHARP_SETTLE_MS)).toBe(true);
  });

  it('shows a guarded page that starts moving while it backs off within the first wait, however often it changes', async () => {
    // Arrange: two shots in a row found the page unchanged, so the next waits
    const r = rig(true, 1);
    let answered = 0;
    const answer = async (pixels: string) => {
      for (; answered < r.shots.length; answered += 1) {
        await r.shot(pixels);
        r.advance(SHARP_ECHO_MS);
      }
    };
    r.subject.arrived('A', 'A', null);
    await answer('masked A');
    r.subject.arrived('B', 'B', null);
    await answer('masked A');
    r.subject.arrived('C', 'C', null);
    await answer('masked A');
    const before = r.shots.length;
    // Act: the page now changes every 50 ms, faster than the wait
    for (let n = 0; n < 12; n += 1) {
      r.subject.arrived(`M${String(n)}`, `M${String(n)}`);
      r.advance(50);
    }
    await r.flush();
    // Assert: a shot was taken inside the first wait and its picture was sent
    expect(r.shots.length).toBeGreaterThan(before);
    await r.shot('masked M');
    expect(r.sends.at(-1)).toEqual({ pixels: 'masked M', sharp: true, event: undefined });
  });
});
