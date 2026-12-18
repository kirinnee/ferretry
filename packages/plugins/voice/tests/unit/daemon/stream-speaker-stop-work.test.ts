import { describe, expect, test } from 'bun:test';
import { count, type Said, TV, tvFor, world } from '../../support/daemon/tv-turn.ts';

/**
 * ROUND 5 OF P1-3: THE CALLER'S "STOP." INSIDE A TURN ANOTHER VOICE OPENED ALSO STOPS THE WORK, ONCE. A TV keeps one turn open over
 * the reply; the caller says "Stop." in it. The final text is the TV's words with her "Stop." among them, which is not a bare stop, so
 * the lock drops the mostly-TV turn and, before this, nothing owed the ferret the stop (its work ran on; it got a plain cut note).
 * The daemon now sends ONE stop-and-wait (the existing StopNote/StopAlone path, one stable send id) when a window of hers that scored as
 * the caller (the bare-stop bar) holds a stop word WHOLE, by the engine's own word times. The window tie alone (which may cut the reply
 * AUDIO) is never enough, so another voice's "no" beside her "yeah" never stops the work, and the TV's own words stay unsent.
 *
 * The REAL `VoiceStream` (speaker rig) feeds the REAL page gate, frame by frame, as the page would read the downlink.
 */

/** The messages the ferret was handed after the turn opened, and those that are the instruction to stop and wait. */
const handed = (w: Awaited<ReturnType<typeof world>>): readonly string[] => w.r.sent.slice(w.sent);
const waits = (messages: readonly string[]): readonly string[] => messages.filter(m => m.includes('[interrupted:'));

/** The whole turn, then well past the pause that ends it and the machine's own bound on a stop nobody took on. */
const through = async (w: Awaited<ReturnType<typeof world>>): Promise<void> => {
  await tvFor(w, 6_000);
  await w.r.talk(8_000);
  w.driver.pump();
};

describe('the caller’s stop inside a turn the TV opened stops the work, once', () => {
  test.each([[1.6], [2.0], [2.5], [3.0], [3.8]])(
    'native word times: "Stop." %s s into a continuous TV turn (her window holds it): exactly ONE stop-and-wait, nothing else sent',
    async at => {
      const w = await world({ said: [['Stop.', at * 1000]], timed: true, runtime: 'native' });
      await through(w);
      expect(handed(w)).toHaveLength(1);
      expect(waits(handed(w))).toHaveLength(1);
      expect(w.r.sendIds.slice(w.sent)).toEqual(['spk123:stop:2']);
      // the TV's words are never sent, and the page never interrupts the work itself (the daemon's judge does, once)
      expect(w.driver.effects).not.toContain('interruptWork');
      expect(count(w.driver.effects, 'stop')).toBeGreaterThanOrEqual(1);
    },
    30_000,
  );

  test('the page cut the reply audio AND the daemon stops the work: still exactly one "[interrupted:" message', async () => {
    const w = await world({ said: [['Stop.', 2_500]], timed: true, runtime: 'native' });
    await through(w);
    expect(count(w.driver.effects, 'stop')).toBeGreaterThanOrEqual(1);
    expect(waits(handed(w))).toHaveLength(1);
    expect(handed(w)).toHaveLength(1);
    // a long while later nothing more goes (a second stop would be a second send)
    await w.r.talk(10_000);
    expect(handed(w)).toHaveLength(1);
  });

  test('working (no reply playing): the caller’s "Stop." in the TV’s turn is one stop-and-wait too', async () => {
    const w = await world({ said: [['Stop.', 2_500]], timed: true, runtime: 'native', working: true });
    await through(w);
    expect(waits(handed(w))).toHaveLength(1);
    expect(handed(w)).toHaveLength(1);
  });
});

describe('another voice never stops the work', () => {
  test('a TV-only turn (its own "no", "wait" and "stop" in it): nothing is sent', async () => {
    const w = await world({
      said: [],
      timed: true,
      runtime: 'native',
      tv: TV('the game is on no way wait for it the crowd roars and stop now'),
    });
    await through(w);
    expect(handed(w)).toHaveLength(0);
    expect(w.driver.effects).not.toContain('interruptWork');
  });

  test('a TV "no" inside the caller’s "yeah" window (it holds only part of the word): the audio may cut, the work is not stopped', async () => {
    // her "yeah" (1.0 s) makes the windows 0-1.5 s and 0.75-2.25 s hers; the TV's "no" runs 2.05-2.35 s: her window holds 0.2 s of
    // it (the audio tie), 0.1 s of it is outside (not the whole word: no stop for the work)
    const tvAt: readonly Said[] = [
      ['the', 0],
      ['game', 450],
      ['is', 2_700 - 450 * 3],
      ['no', 2_050],
      ['way', 2_800],
      ['it', 3_250],
      ['is', 3_700],
      ['tied', 4_150],
      ['now', 4_600],
      ['and', 5_050],
    ];
    const w = await world({ said: [['yeah', 1_000]], timed: true, runtime: 'native', tvAt });
    await through(w);
    expect(waits(handed(w))).toHaveLength(0);
    expect(w.driver.effects).not.toContain('interruptWork');
  });

  test('a TV "no" after the caller’s "yeah", clear of her window: nothing is sent', async () => {
    const tv = TV('the game is on tonight and no one knows louder than ever before now and then again for the');
    const w = await world({ said: [['yeah', 1_200]], timed: true, runtime: 'native', tv });
    await through(w);
    expect(handed(w).filter(m => m.includes('[interrupted:'))).toHaveLength(0);
    expect(w.driver.effects).not.toContain('interruptWork');
  });
});

describe('engines that give no word times keep today’s behaviour (declared)', () => {
  test('WebAssembly: "Stop." 2.0 s into the TV’s turn cuts the reply audio and sends no stop-and-wait on its own', async () => {
    const w = await world({ said: [['Stop.', 2_000]], timed: false, runtime: 'wasm' });
    await through(w);
    expect(count(w.driver.effects, 'stop')).toBeGreaterThanOrEqual(1);
    expect(w.driver.effects).not.toContain('interruptWork');
    // no word times: the window tie alone is never taken for the work (a TV "no" beside her "yeah" would stop it)
    expect(waits(handed(w)).length).toBeLessThanOrEqual(1);
    expect(handed(w).every(m => !m.includes('crowd'))).toBe(true);
  });
});
