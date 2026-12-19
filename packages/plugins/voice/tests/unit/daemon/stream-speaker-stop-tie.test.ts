import { describe, expect, test } from 'bun:test';
import { count, TV, tvFor, world } from '../../support/daemon/tv-turn.ts';

/**
 * ROUND 3 OF P1-3: THE STOP WORD IS TIED TO THE CALLER BY TIME, IN THE DAEMON. A TV (or the reply's echo) keeps one turn open over
 * the reply; the caller says "Stop." inside it, wherever in it that falls. The published verdict moves other -> me ONLY when a window
 * scored as the caller overlaps the audio where a stop word was heard (the engine's word times, else the audio the decode that first held
 * it was given); the page cuts the reply AUDIO on that move, whichever revision held the word. Another voice never cuts it, and the page
 * never stops the WORK (the daemon's judge does, once).
 *
 * The REAL `VoiceStream` (speaker rig) feeds the REAL page gate, frame by frame, as the page would read the downlink.
 */

describe('the stop word is tied to the caller by time: the phase sweep', () => {
  test.each([[1.6], [2.0], [2.5], [3.0], [3.8]])(
    'native word times: a continuous TV turn over the reply, the caller says "Stop." %s s into it (her windows score as the caller): the reply AUDIO is cut, the work is not interrupted',
    async at => {
      const w = await world({ said: [['Stop.', at * 1000]], timed: true, runtime: 'native' });
      await tvFor(w, 6_000);
      expect(count(w.driver.effects, 'stop')).toBeGreaterThanOrEqual(1);
      expect(w.driver.effects).not.toContain('interruptWork');
    },
    30_000,
  );

  test.each([[1.6], [2.0], [2.5]])(
    'WebAssembly (no word times; the audio of the decode that first held it): "Stop." %s s into the TV’s turn cuts the reply audio',
    async at => {
      const w = await world({ said: [['Stop.', at * 1000]], timed: false, runtime: 'wasm' });
      await tvFor(w, 6_000);
      expect(count(w.driver.effects, 'stop')).toBeGreaterThanOrEqual(1);
      expect(w.driver.effects).not.toContain('interruptWork');
    },
    30_000,
  );
});

describe('another voice never cuts the reply, never stops the work', () => {
  test.each(['native', 'wasm'] as const)(
    '%s: a TV-only turn over the reply (its own "no" and "wait" in it): never cut',
    async runtime => {
      const w = await world({
        said: [],
        timed: runtime === 'native',
        runtime,
        tv: TV('the game is on no way wait for it the crowd roars and stop now'),
      });
      await tvFor(w, 6_000);
      expect(count(w.driver.effects, 'stop')).toBe(0);
      expect(w.driver.effects).not.toContain('interruptWork');
      expect(w.r.snapshots().some(s => s.speaker?.verdict === 'me' && s.state === 'hearing' && s.turn > 1)).toBe(false);
      await w.r.talk(4_000);
      w.driver.pump();
      expect(count(w.driver.effects, 'stop')).toBe(0);
      expect(w.r.sent).toHaveLength(w.sent);
    },
  );

  test('round-2 A: the TV’s “no way the game is tied”, then the caller’s “yeah” over it (a window scores as her): no cut', async () => {
    // the TV's own "no" at 0.9 s (after the first window gave its verdict); the caller says "yeah" at 2.5 s, her window clear of it
    const tv = TV('the game no way it is tied and the crowd roars louder than ever before now and then');
    const w = await world({ said: [['yeah', 2_500]], timed: true, runtime: 'native', tv });
    await tvFor(w, 6_000);
    expect(count(w.driver.effects, 'stop')).toBe(0);
    expect(w.driver.effects).not.toContain('interruptWork');
  });

  test('round-2 B: working, the TV’s “wait for it” held, then the caller’s “yeah” over it: the page interrupts nothing', async () => {
    const tv = TV('the game wait for it the results are in and the crowd roars louder than ever before now and then');
    const w = await world({ said: [['yeah', 2_500]], timed: true, runtime: 'native', working: true, tv });
    await tvFor(w, 6_000);
    expect(w.driver.effects).not.toContain('interruptWork');
    expect(count(w.driver.effects, 'stop')).toBe(0);
  });

  test('a TV stop word AFTER the caller’s “yeah” moved nothing: no cut (native word times)', async () => {
    // her "yeah" at 1.2 s makes ONE window score as her (0.75-2.25 s); the TV's "no" is at 2.7 s, clear of it: the first revision after the move holds it
    const tv = TV('the game is on tonight and no one knows louder than ever before now and then again for the');
    const w = await world({ said: [['yeah', 1_200]], timed: true, runtime: 'native', tv });
    await tvFor(w, 6_000);
    expect(count(w.driver.effects, 'stop')).toBe(0);
    expect(w.driver.effects).not.toContain('interruptWork');
  });
});
