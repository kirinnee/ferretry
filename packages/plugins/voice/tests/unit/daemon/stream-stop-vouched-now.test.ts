import { describe, expect, test } from 'bun:test';
import { STOP_ALONE_MS } from '../../../daemon/lib/stream/stop-alone.ts';
import { busy, type Busy, SCENES } from '../../support/daemon/busy-locked.ts';
import { CALLER, NEAR } from '../../support/daemon/speaker-rig.ts';

/**
 * A STOP ENDS THE FERRET'S WORK AS A SEND-NOW ONLY WHEN IT IS VOUCHED (review round 3 of the page's work stop). The one predicate: the lock
 * is `locked` (so the page does NOT interrupt the work itself) AND an actual speaker reading vouches for the stop (a caller window at the
 * bare-stop bar). With no reading (the detector failed or timed out, nothing to read in silent work), or one under the bar, the stop goes
 * plain exactly as before the fix. With the lock off the page interrupts the work, so the machine's send must not end a second turn.
 * The REAL `VoiceStream` and send adapter against a ferret that stays busy; the assertion is the ferret's turn.
 */

/** No reading of the speaker: the embedder breaks, or never answers (a timed-out detector). */
const NO_READING: readonly [string, (b: Busy) => void][] = [
  [
    'the detector fails',
    ({ fake }) => {
      fake.fail = true;
    },
  ],
  [
    'the detector times out',
    ({ fake }) => {
      fake.hangFrom = fake.calls.length + 1;
    },
  ],
];

describe.each(NO_READING)('locked, but %s: an UNVERIFIED Stop never interrupts the work', (_why, break_) => {
  test.each(SCENES)('%s', async (_name, scene) => {
    const b = await busy('Stop.', CALLER);
    break_(b);
    await scene(b);
    expect(b.ferret.state.active).toBe(true);
    expect(b.ferret.state.interrupts).toBe(0);
    expect(b.ferret.state.queued.length).toBeGreaterThan(0); // the stop still reached the ferret, plain, behind the work
  });
});

describe('locked, a reading under the bare-stop bar: an unsure Stop never interrupts the work', () => {
  test.each(SCENES)('%s', async (_name, scene) => {
    const b = await busy('Stop.', NEAR);
    await scene(b);
    expect(b.ferret.state.active).toBe(true);
    expect(b.ferret.state.interrupts).toBe(0);
  });
});

describe("the lock is still learning: the page interrupts the work, so the machine's Stop is plain (one interrupt)", () => {
  test("the page interrupts, replacement work starts, the machine's stop does not stop it", async () => {
    const b = await busy('Stop.', CALLER, 'on', false);
    await b.r.talk(600, true);
    b.ferret.interrupt();
    b.ferret.work();
    await b.r.talk(STOP_ALONE_MS + 3_000);
    expect(b.ferret.state.interrupts).toBe(1);
    expect(b.ferret.state.active).toBe(true);
  });
});

describe("a page that sends no speaker key reads no lock: it interrupts, so the machine's Stop is plain", () => {
  test('one Stop is one interrupt', async () => {
    const b = await busy('Stop.', CALLER, 'none');
    await b.r.talk(600, true);
    b.ferret.interrupt();
    b.ferret.work();
    await b.r.talk(STOP_ALONE_MS + 3_000);
    expect(b.ferret.state.interrupts).toBe(1);
    expect(b.ferret.state.active).toBe(true);
  });
});

describe("lock off: ONE Stop is exactly ONE interrupt (the page's), replacement work included", () => {
  test("the page interrupts, replacement work starts, the machine's stop does not stop it", async () => {
    const b = await busy('Stop.', CALLER, 'off');
    await b.r.talk(600, true);
    b.ferret.interrupt(); // the page's interruptWork for the stop word
    b.ferret.work(); // the ferret starts replacement work before the machine's send lands
    await b.r.talk(STOP_ALONE_MS + 3_000);
    expect(b.ferret.state.interrupts).toBe(1);
    expect(b.ferret.state.active).toBe(true); // the replacement work was not stopped by the daemon's send
  });
});
