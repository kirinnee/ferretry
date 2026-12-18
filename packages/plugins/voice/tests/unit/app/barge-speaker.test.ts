import { describe, expect, test } from 'bun:test';
import { type SpeakerSnapshot, UNIT_MS, UNIT_SAMPLES } from '../../../contract/index.ts';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';
import { createSpeakerBarge, gateWords } from '../../../app/lib/voice-mode/barge-speaker.ts';

/**
 * SPEAKER LOCK, BARGE-IN (`barge-speaker.ts`, wired in `barge-wiring.ts`). The decision is pure (a snapshot or words in, a gate out);
 * the wiring tests drive the REAL detector with the machine's snapshots built here. Outside lock `locked` nothing changes: the
 * existing barge tests (`barge-wiring.test.ts`, `barge-confirm.test.ts`) are that proof, and the cases below repeat the owner's
 * sentences under every other lock state.
 */

const level = (rms: number): Int16Array => new Int16Array(UNIT_SAMPLES).fill(Math.round(rms * 32768));
const ROOM = level(0.003);
const SPEECH = level(0.1);

type Effect = 'pause' | 'resume' | 'stop' | 'interruptWork';

function rig() {
  const effects: Effect[] = [];
  const wiring = createBargeWiring({
    pause: () => effects.push('pause'),
    resume: () => effects.push('resume'),
    stop: () => effects.push('stop'),
    interruptWork: () => effects.push('interruptWork'),
  });
  let units = 0;
  const feed = (samples: Int16Array, count: number): void => {
    for (let at = 0; at < count; at += 1) {
      units += 1;
      wiring.unit(samples, true, false);
    }
  };
  const hearing = (speaker?: SpeakerSnapshot, turn = 3): void =>
    wiring.snapshot({ state: 'hearing', turn, began: units, ...(speaker === undefined ? {} : { speaker }) });
  const update = (speaker?: SpeakerSnapshot, turn = 3): void =>
    wiring.snapshot({ state: 'hearing', turn, ...(speaker === undefined ? {} : { speaker }) });
  feed(ROOM, 75); // a quiet room learned, the reply playing
  return { effects, wiring, feed, hearing, update, ms: () => units * UNIT_MS };
}

const locked = (verdict?: SpeakerSnapshot['verdict']): SpeakerSnapshot =>
  verdict === undefined ? { lock: 'locked' } : { lock: 'locked', verdict };

describe('gateWords: the pure rule', () => {
  test.each([
    // [verdict, text, gate]
    [undefined, 'please change', 'wait'],
    ['unsure', 'please change', 'wait'],
    ['me', 'please change', 'go'],
    ['other', 'please change', 'drop'],
    [undefined, 'Stop.', 'go'],
    ['unsure', 'Stop.', 'go'],
    ['me', 'Stop.', 'go'],
    ['other', 'Stop.', 'drop'],
    ['other', 'hold on', 'drop'],
    [undefined, 'hold on', 'go'],
    ['other', 'mm-hm', 'go'], // not words that would stop anything: today's rule, nothing to gate
    [undefined, 'yeah', 'go'],
  ] as const)('verdict %s, "%s" is %s', (verdict, text, gate) => {
    expect(gateWords(verdict, text)).toBe(gate);
  });
});

describe('createSpeakerBarge: the lock states', () => {
  test.each([
    ['learning', { lock: 'learning', verdict: 'other' }],
    ['off', { lock: 'off' }],
    ['unavailable', { lock: 'unavailable' }],
    ['no speaker key', undefined],
  ] as const)('%s: everything goes, nothing resumes, no pause is held', (_name, speaker) => {
    const s = createSpeakerBarge();
    expect(s.snapshot({ state: 'hearing', turn: 1, speaker })).toEqual({ resume: false, release: [] });
    expect(s.words(1, 'please change')).toBe('go');
    expect(s.words(1, 'Stop.')).toBe('go');
    expect(s.holdsPause).toBe(false);
  });

  test('leaving the lock forgets every verdict', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 1, speaker: locked('other') });
    expect(s.holdsPause).toBe(true);
    s.snapshot({ state: 'hearing', turn: 1, speaker: { lock: 'learning' } });
    expect(s.holdsPause).toBe(false);
    s.snapshot({ state: 'hearing', turn: 1, speaker: locked() });
    expect(s.words(1, 'please change')).toBe('wait');
  });

  test('waiting words are released when the verdict is me, and dropped when it is other', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 4, speaker: locked() });
    expect(s.words(4, 'please')).toBe('go');
    expect(s.words(4, 'please change')).toBe('wait');
    expect(s.snapshot({ state: 'hearing', turn: 4, speaker: locked('unsure') })).toEqual({
      resume: false,
      release: [],
    });
    expect(s.snapshot({ state: 'hearing', turn: 4, speaker: locked('me') })).toEqual({
      resume: false,
      release: [{ turn: 4, text: 'please change' }],
    });
    s.snapshot({ state: 'hearing', turn: 5, speaker: locked() });
    expect(s.words(5, 'please change')).toBe('wait');
    expect(s.snapshot({ state: 'hearing', turn: 5, speaker: locked('other') })).toEqual({ resume: true, release: [] });
    expect(s.snapshot({ state: 'hearing', turn: 5, speaker: locked('me') }).release).toEqual([]);
  });

  test('a final verdict on the turn just over still decides its late words', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 6, speaker: locked('other') });
    s.snapshot({ state: 'listening', turn: 6, speaker: locked('other') });
    expect(s.holdsPause).toBe(false); // the turn is over: the next sound is a new turn
    expect(s.words(6, 'please change')).toBe('drop');
  });

  test('the same verdict twice on a turn is one resume (edge, not level)', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 7, speaker: locked() });
    expect(s.snapshot({ state: 'hearing', turn: 7, speaker: locked('other') })).toEqual({ resume: true, release: [] });
    expect(s.snapshot({ state: 'hearing', turn: 7, speaker: locked('other') })).toEqual({ resume: false, release: [] });
    expect(s.snapshot({ state: 'listening', turn: 7, speaker: locked('other') })).toEqual({
      resume: false,
      release: [],
    });
    // the next turn judged other is a new edge
    expect(s.snapshot({ state: 'hearing', turn: 8, speaker: locked('other') })).toEqual({ resume: true, release: [] });
  });

  test('a verdict for turn N is not applied to the words of turn N+1', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 6, speaker: locked('other') });
    s.snapshot({ state: 'listening', turn: 6, speaker: locked('other') });
    expect(s.words(6, 'please change')).toBe('drop');
    expect(s.words(7, 'please change')).toBe('wait');
    expect(s.words(7, 'Stop.')).toBe('go');
    s.snapshot({ state: 'hearing', turn: 7, speaker: locked() });
    expect(s.holdsPause).toBe(false);
  });
});

describe('createSpeakerBarge: the verdict follows the turn (P1-3)', () => {
  test('a stop word heard while the verdict is other is dropped for good: the turn moving to me releases nothing (round 2)', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 9, speaker: locked('other') });
    expect(s.words(9, 'the reply goes on Stop.')).toBe('drop');
    // the verdict being other again changes nothing, and it is no new resume
    expect(s.snapshot({ state: 'hearing', turn: 9, speaker: locked('other') })).toEqual({ resume: false, release: [] });
    expect(s.holdsPause).toBe(true);
    // nothing in that text is tied to the caller: the window's me releases none of it, and the pause comes back
    expect(s.snapshot({ state: 'hearing', turn: 9, speaker: locked('me') })).toEqual({ resume: false, release: [] });
    expect(s.holdsPause).toBe(false);
    expect(s.everOther(9)).toBe(true);
    expect(s.words(9, 'the reply goes on Stop. Stop.')).toBe('go'); // the first revision after the window added a stop word
  });

  test('a turn that stays other releases nothing, and the stop word of an earlier turn is not given to a later one', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 9, speaker: locked('other') });
    expect(s.words(9, 'Stop.')).toBe('drop');
    expect(s.snapshot({ state: 'listening', turn: 9, speaker: locked('other') }).release).toEqual([]);
    expect(s.snapshot({ state: 'hearing', turn: 10, speaker: locked('me') }).release).toEqual([]);
  });

  test('two real words judged other are dropped for good (only a stop word is held for a later me)', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 9, speaker: locked() });
    expect(s.words(9, 'please change')).toBe('wait');
    s.snapshot({ state: 'hearing', turn: 9, speaker: locked('other') });
    expect(s.snapshot({ state: 'hearing', turn: 9, speaker: locked('me') }).release).toEqual([]);
  });
});

describe('barge-in while locked', () => {
  test('another voice talks over the reply: it pauses, then resumes at once on the verdict, and never stops', () => {
    const r = rig();
    r.hearing(locked());
    r.feed(SPEECH, 10);
    expect(r.effects).toEqual(['pause']);
    r.update(locked('other'));
    expect(r.effects).toEqual(['pause', 'resume']);
    r.wiring.words({ turn: 3, text: 'please change the colour' });
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.feed(SPEECH, 100); // it keeps talking: no new pause either
    r.feed(ROOM, 100);
    expect(r.effects).toEqual(['pause', 'resume']);
  });

  test('a verdict kept after the turn ends is not a new verdict: the owner’s instant pause over the reply is not given back every tick', () => {
    const r = rig();
    r.hearing(locked());
    r.feed(SPEECH, 10);
    r.update(locked('other'));
    r.feed(SPEECH, 40);
    // the TV's turn 3 is over; the machine keeps its verdict and re-sends it every tick until the next turn opens
    r.wiring.snapshot({ state: 'listening', turn: 3, speaker: locked('other') });
    r.feed(ROOM, 60);
    r.effects.length = 0;
    r.feed(SPEECH, 10);
    expect(r.effects).toEqual(['pause']);
    r.wiring.snapshot({ state: 'listening', turn: 3, speaker: locked('other') });
    r.feed(SPEECH, 20);
    expect(r.effects).toEqual(['pause']);
  });

  test('a turn judged other before the sound is 300 ms long makes no pause at all', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 25);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.wiring.words({ turn: 3, text: 'please change the colour' });
    r.feed(ROOM, 100);
    expect(r.effects).toEqual([]);
  });

  test('the person’s two words: paused, they wait, and stop once the verdict is me', () => {
    const r = rig();
    r.hearing(locked());
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'please change' });
    expect(r.effects).toEqual(['pause']);
    r.update(locked('unsure'));
    expect(r.effects).toEqual(['pause']);
    r.update(locked('me'));
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('two words with the verdict already me stop at once', () => {
    const r = rig();
    r.hearing(locked('me'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'please change' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('two words never judged stay paused until the pause’s own bound (the reply is given back)', () => {
    const r = rig();
    r.hearing(locked());
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'please change' });
    r.feed(ROOM, 100);
    expect(r.effects).toEqual(['pause', 'resume']);
  });

  test.each([[undefined], ['unsure'], ['me']] as const)('the person’s "stop" with verdict %s stops', verdict => {
    const r = rig();
    r.hearing(locked(verdict));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a stop word said by a voice judged other afterwards does not stop (the verdict came first)', () => {
    const r = rig();
    r.hearing(locked());
    r.feed(SPEECH, 10);
    r.update(locked('other'));
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'resume']);
  });

  test('a turn another voice opened: a stop word heard while the verdict is other cuts nothing; the caller’s new "Stop." after the window pauses + cuts', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10); // the other voice: no pause at all
    expect(r.effects).toEqual([]);
    r.feed(SPEECH, 10); // the caller joins in: still other, still nothing
    r.wiring.words({ turn: 3, text: 'the reply goes on Stop.' });
    expect(r.effects).toEqual([]);
    r.update(locked('me')); // a window scored as the caller: the words so far are still the other voice's
    expect(r.effects).toEqual([]);
    r.wiring.words({ turn: 3, text: 'the reply goes on Stop. Stop.' });
    expect(r.effects).toEqual(['stop']);
    r.feed(SPEECH, 10);
    expect(r.effects).toEqual(['stop']); // already cut: not paused again
  });

  test('the same turn moving to me while the caller is still talking pauses the reply at once, and the stop word then cuts it', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    expect(r.effects).toEqual([]);
    r.update(locked('me'));
    r.feed(SPEECH, 10);
    expect(r.effects).toEqual(['pause']);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a turn that stays other never pauses or cuts, whatever is said in it', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 30);
    r.wiring.words({ turn: 3, text: 'the reply goes on Stop.' });
    r.update(locked('other'));
    r.feed(SPEECH, 30);
    r.wiring.words({ turn: 3, text: 'the reply goes on Stop. wait' });
    r.update(locked('other'), 4);
    expect(r.effects).toEqual([]);
  });

  test('another voice does not interrupt the ferret’s work either', () => {
    const effects: Effect[] = [];
    const wiring = createBargeWiring({
      pause: () => effects.push('pause'),
      resume: () => effects.push('resume'),
      stop: () => effects.push('stop'),
      interruptWork: () => effects.push('interruptWork'),
    });
    for (let at = 0; at < 75; at += 1) wiring.unit(ROOM, false, true);
    wiring.snapshot({ state: 'hearing', turn: 3, began: 75, speaker: { lock: 'locked', verdict: 'other' } });
    wiring.words({ turn: 3, text: 'please change the colour now' });
    wiring.words({ turn: 3, text: 'Stop.' });
    expect(effects).toEqual([]);
  });
});

/** A rig whose ferret is WORKING (no reply playing), to see what the speech can interrupt. */
function workRig() {
  const effects: Effect[] = [];
  const wiring = createBargeWiring({
    pause: () => effects.push('pause'),
    resume: () => effects.push('resume'),
    stop: () => effects.push('stop'),
    interruptWork: () => effects.push('interruptWork'),
  });
  for (let at = 0; at < 75; at += 1) wiring.unit(ROOM, false, true);
  const snap = (state: 'hearing' | 'working', verdict: 'me' | 'other', began?: number): void =>
    wiring.snapshot({
      state,
      turn: 3,
      ...(began === undefined ? {} : { began }),
      speaker: { lock: 'locked', verdict },
    });
  return { effects, wiring, snap };
}

describe('a turn another voice opened never lets that voice’s words through once it moves to me (round 1)', () => {
  const TV = 'and the weather tomorrow yeah will be sunny';

  test('reply playing: the TV’s two real words after the move to me do not pause, stop or resume', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'and the weather' });
    r.update(locked('me')); // the caller’s “yeah” scored as the caller
    r.wiring.words({ turn: 3, text: TV });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
  });

  test('working: the TV’s many words after the move to me never interrupt the work', () => {
    const r = workRig();
    r.snap('hearing', 'other', 75);
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow' });
    r.snap('hearing', 'me');
    r.wiring.words({ turn: 3, text: TV });
    r.wiring.words({ turn: 3, text: `${TV} and then the news at nine tonight` });
    expect(r.effects).toEqual([]);
  });

  test('a "Stop." heard under other is not released by the window; the caller’s next one cuts once', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow Stop.' });
    expect(r.effects).toEqual([]);
    r.update(locked('me'));
    expect(r.effects).toEqual([]);
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow Stop. Stop.' });
    expect(r.effects.filter(each => each === 'stop')).toHaveLength(1);
    expect(r.effects).not.toContain('interruptWork');
    r.wiring.words({ turn: 3, text: `${TV} Stop. Stop. wait` });
    expect(r.effects.filter(each => each === 'stop')).toHaveLength(1);
  });

  test('a stop word said after the move to me is a cut of the reply audio', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.update(locked('me'));
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects.filter(each => each === 'stop')).toHaveLength(1);
  });

  test('the pure gate: two real words stay dropped for a turn that was ever other, a stop word passes', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked('other') });
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') });
    expect(s.words(3, 'hello')).toBe('go'); // one word is not stopping text
    expect(s.words(3, 'hello please change')).toBe('drop');
    const t = createSpeakerBarge();
    t.snapshot({ state: 'hearing', turn: 3, speaker: locked('other') });
    t.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') });
    expect(t.words(3, 'Stop.')).toBe('go');
  });
});

describe('a stop word in an ever-other turn is the caller’s only when it is NEW after the window that vouched (round 2)', () => {
  test('A: reply playing, the TV’s “no” before the window, then a window me and more TV: no cut', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'no way the game is tied' });
    r.update(locked('me')); // a window scored as the caller (a “yeah”)
    r.wiring.words({ turn: 3, text: 'no way the game is tied yeah and the crowd' });
    r.update(locked('me'));
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
  });

  test('B: working, the TV’s “wait” held under other, then a window me: no interruption, no cut', () => {
    const r = workRig();
    r.snap('hearing', 'other', 75);
    r.wiring.words({ turn: 3, text: 'wait for it the results are' });
    r.snap('hearing', 'me');
    r.wiring.words({ turn: 3, text: 'wait for it the results are in' });
    expect(r.effects).toEqual([]);
  });

  test('a TV “no” in a revision after the first one that followed the window is dropped as well', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'the game is tied' });
    r.update(locked('me'));
    r.wiring.words({ turn: 3, text: 'the game is tied and the crowd' });
    r.wiring.words({ turn: 3, text: 'the game is tied and the crowd says no' });
    expect(r.effects).not.toContain('stop');
  });

  test('the caller’s “Stop.” said after the TV’s words and vouched by a window: one pause and one cut', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow' });
    r.update(locked('me'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow Stop.' });
    r.update(locked('me'));
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow Stop. will be sunny' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('working: the caller’s “Stop.” in that turn cuts nothing it should not and never interrupts the work from the page', () => {
    const r = workRig();
    r.snap('hearing', 'other', 75);
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow' });
    r.snap('hearing', 'me');
    r.wiring.words({ turn: 3, text: 'and the weather tomorrow Stop.' });
    expect(r.effects).not.toContain('interruptWork');
  });

  test('the pure gate: a stop word already in the text at the window drops; one added after it goes, once', () => {
    const s = createSpeakerBarge();
    s.snapshot({ state: 'hearing', turn: 3, speaker: locked('other') });
    expect(s.words(3, 'the game is tied wait')).toBe('drop');
    expect(s.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') }).release).toEqual([]);
    expect(s.words(3, 'the game is tied wait for it')).toBe('drop');
    const t = createSpeakerBarge();
    t.snapshot({ state: 'hearing', turn: 3, speaker: locked('other') });
    t.words(3, 'the game is tied'); // the TV's words (dropped under other)
    t.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') });
    expect(t.words(3, 'the game is tied Stop.')).toBe('go');
    expect(t.words(3, 'the game is tied Stop. no')).toBe('drop');
  });
});

describe('a held stop word is released only by a window, never by the final judge alone (round 1, ruling A)', () => {
  test('working: a TV “wait”, then the final judge says me (the 8 s grace) → the work is not interrupted', () => {
    const r = workRig();
    r.snap('hearing', 'other', 75);
    r.wiring.words({ turn: 3, text: 'wait' });
    r.snap('working', 'me'); // the turn ended: the final judge, not a window
    r.wiring.words({ turn: 3, text: 'wait', final: true });
    expect(r.effects).toEqual([]);
  });

  test('reply playing: the final judge’s me does not cut the reply for a held stop word either', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.wiring.snapshot({ state: 'working', turn: 3, speaker: { lock: 'locked', verdict: 'me' } });
    expect(r.effects).not.toContain('stop');
  });

  test('the pure gate: a stop word after a final-judge me is dropped; a window-made me still lets it go', () => {
    const final = createSpeakerBarge();
    final.snapshot({ state: 'hearing', turn: 3, speaker: locked('other') });
    final.snapshot({ state: 'working', turn: 3, speaker: locked('me') });
    expect(final.words(3, 'wait')).toBe('drop');
    const window = createSpeakerBarge();
    window.snapshot({ state: 'hearing', turn: 3, speaker: locked('other') });
    window.snapshot({ state: 'hearing', turn: 3, speaker: locked('me') });
    expect(window.words(3, 'wait')).toBe('go');
  });

  test('a stop word new after the window, then the final judge: cut once', () => {
    const r = rig();
    r.hearing(locked('other'));
    r.feed(SPEECH, 10);
    r.update(locked('me'));
    r.wiring.words({ turn: 3, text: 'Stop.' });
    r.wiring.snapshot({ state: 'working', turn: 3, speaker: { lock: 'locked', verdict: 'me' } });
    r.wiring.words({ turn: 3, text: 'Stop.', final: true });
    expect(r.effects.filter(each => each === 'stop')).toHaveLength(1);
  });
});

describe('every other lock state is today’s behaviour', () => {
  test.each([
    ['learning', { lock: 'learning', verdict: 'other' }],
    ['off', { lock: 'off' }],
    ['unavailable', { lock: 'unavailable' }],
    ['no speaker key', undefined],
  ] as const)('%s: a verdict never matters: pause, then two words stop', (_name, speaker) => {
    const r = rig();
    r.hearing(speaker);
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'please change' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('"stop" alone stops under a learning lock, whatever the verdict', () => {
    const r = rig();
    r.hearing({ lock: 'learning', verdict: 'other' });
    r.feed(SPEECH, 10);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });
});
