import { describe, expect, test } from 'bun:test';
import { UNIT_MS, UNIT_SAMPLES } from '../../../contract/index.ts';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';

/**
 * THE NOISE FIXTURES (voice noise plan, N1): a cough, typing and a fan switching on go through the REAL detector, the pause-confirm
 * machine and speech-wins, with the machine's words absent (a noise has none). Each must pause the reply and then give it back, with
 * no stop, no interrupt of the ferret's work, and nothing said to the machine (the only effects are the four the panel carries out).
 * The shapes are the synthetic ones of the plan's measurement (§1.3): they show which SHAPES trip the loudness rule, not room rates.
 */

type Effect = 'pause' | 'resume' | 'stop' | 'interruptWork';
/** `armed`: the reader is active. `sounding`: its sound is in the player (defaults to `armed`). */
/** `raw`: the microphone before the canceller, given only where the canceller changed the unit (it filtered it). */
type Feed = { armed?: boolean; working?: boolean; sounding?: boolean; raw?: Int16Array };

function rig() {
  const effects: Effect[] = [];
  const at: number[] = [];
  let units = 0;
  const note = (effect: Effect): void => {
    effects.push(effect);
    at.push(units);
  };
  const wiring = createBargeWiring({
    pause: () => note('pause'),
    resume: () => note('resume'),
    stop: () => note('stop'),
    interruptWork: () => note('interruptWork'),
  });
  /** One unit of the microphone. */
  const feed = (samples: Int16Array, options: Feed = {}): void => {
    units += 1;
    const armed = options.armed ?? true;
    wiring.unit(samples, armed, options.working ?? false, options.sounding ?? armed, 0, options.raw);
  };
  const feedAll = (units_: readonly Int16Array[], options?: Feed): void => {
    for (const each of units_) feed(each, options);
  };
  // `units` is also the number of the next microphone unit: the count the machine places a turn's `began` on.
  return { effects, at, wiring, feed, feedAll, ms: () => units * UNIT_MS, unit: () => units };
}

const level = (rms: number): Int16Array => new Int16Array(UNIT_SAMPLES).fill(Math.round(rms * 32768));
const repeat = (samples: Int16Array, count: number): Int16Array[] => Array.from({ length: count }, () => samples);
const ROOM = level(0.003);
const SPEECH = level(0.1);

/** A unit with a 15 ms click at the start (and silence after): `typing at 8 keys/s` is one such unit in every three. */
const click = (): Int16Array => {
  const unit = new Int16Array(UNIT_SAMPLES);
  unit.fill(Math.round(0.14 * 32768), 0, Math.round(0.015 * 16_000));
  return unit;
};

/** A quiet room learned, the reply playing. */
const quietRoom = (r: ReturnType<typeof rig>): void => r.feedAll(repeat(ROOM, 75));

const COUGH = repeat(level(0.2), 9); // 360 ms
const TYPING = Array.from({ length: 50 }, (_, index) => (index % 3 === 0 ? click() : ROOM)); // 2 s, 8 keys/s
const FAN = repeat(level(0.03), 150); // switches on and stays on for 6 s

describe('noise pauses the reply and then gives it back', () => {
  test.each([
    ['a cough', COUGH],
    ['typing at 8 keys a second', TYPING],
    ['a fan switching on', FAN],
  ])('%s: paused, then resumed, never stopped, never interrupting the ferret', (_name, noise) => {
    const r = rig();
    quietRoom(r);
    r.feedAll(noise, { working: true });
    // The room goes back to normal; no words ever arrive for noise.
    r.feedAll(repeat(ROOM, 120), { working: true });
    expect(r.effects).toEqual(['pause', 'resume']);
  });

  test('the pause is heard at the detector’s 300 ms, so it still feels instant, and is over within ~2 s of the noise ending', () => {
    const r = rig();
    quietRoom(r);
    const start = r.ms();
    r.feedAll(COUGH);
    expect(r.at[0]).toBeDefined();
    expect((r.at[0] ?? 0) * UNIT_MS - start).toBeLessThanOrEqual(320);
    const noiseEnded = r.ms();
    r.feedAll(repeat(ROOM, 100));
    expect(r.effects).toEqual(['pause', 'resume']);
    expect((r.at[1] ?? 0) * UNIT_MS - noiseEnded).toBeLessThanOrEqual(1_600);
  });
});

describe('words decide', () => {
  test('one real word stops the reply; the ferret is not working, so its work is untouched', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'please change' });
    expect(r.effects).toEqual(['pause', 'stop']);
    // Nothing resumes after a stop.
    r.feedAll(repeat(ROOM, 100));
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('"stop" alone stops it', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('words stop a playing reply on their own: 280 ms of sound (under the 300 ms rule, so NO pause) and a recognized "Stop."', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 7));
    expect(r.effects).toEqual([]);
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['stop']);
  });

  test('one real word stops a playing reply that never paused; a backchannel does not; the last turn’s late words do not', () => {
    const r = rig();
    // The person's turn 2 was just sent and the reply began; its final words are still arriving.
    r.wiring.snapshot({ state: 'listening', turn: 2, began: 0 });
    // Its speech began a unit before the reply was first heard.
    r.feed(ROOM, { sounding: false });
    quietRoom(r);
    r.wiring.words({ turn: 2, text: 'please change the name' });
    expect(r.effects).toEqual([]);
    // Turn 3 opens over the reply: "mm-hm" is no interruption, a real word is.
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.wiring.words({ turn: 3, text: 'Mm-hm.' });
    expect(r.effects).toEqual([]);
    r.wiring.words({ turn: 3, text: 'actually change it' });
    expect(r.effects).toEqual(['stop']);
  });

  test('words with no reply playing stop nothing', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(ROOM, 3), { armed: false });
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual([]);
  });

  test('"mm-hm" over the reply pauses it, and it resumes: the reply is never lost to a backchannel', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Mm-hm.' });
    r.feedAll(repeat(ROOM, 100));
    expect(r.effects).toEqual(['pause', 'resume']);
  });

  test('one real word while the ferret works interrupts its work (and stops the speech with it), once', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    // The ferret has been working since before the turn opened.
    r.feedAll(repeat(ROOM, 2), { working: true });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'change' });
    expect(r.effects).toEqual(['pause', 'stop', 'interruptWork', 'stop']);
    r.wiring.words({ turn: 3, text: 'change that name' });
    expect(r.effects).toEqual(['pause', 'stop', 'interruptWork', 'stop']);
  });

  test('sound alone never interrupts the ferret’s work, however loud or long, with the reply not playing', () => {
    const r = rig();
    quietRoom(r);
    r.feedAll(repeat(level(0.5), 200), { working: true, armed: false });
    expect(r.effects).toEqual([]);
  });

  test('words of the turn that sent the work are not an interruption of it', () => {
    const r = rig();
    quietRoom(r);
    // Turn 3 was heard and sent; work begins while its final words are still arriving.
    r.wiring.snapshot({ state: 'listening', turn: 3 });
    r.feedAll(repeat(ROOM, 3), { working: true, armed: false });
    r.wiring.words({ turn: 3, text: 'please change the name of the file' });
    expect(r.effects).toEqual([]);
  });

  test('a pause given back by release (the microphone went away) resumes, once', () => {
    const r = rig();
    quietRoom(r);
    r.feedAll(COUGH);
    r.wiring.release();
    r.wiring.release();
    expect(r.effects).toEqual(['pause', 'resume']);
  });
});

// The reply's own words coming back through the microphone (voice echo fix). Every line is invented.
describe('the reply heard back decides nothing', () => {
  const LINE = '…from Cedar Hall, which hosts the chess club every Thursday evening.';
  /** The reply is playing and its line is known; turn 3 opened over it and the person's voice units are in. */
  const playing = (options: { working?: boolean } = {}) => {
    const r = rig();
    r.wiring.spoken(LINE);
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), options);
    return r;
  };

  test('two words of the line heard back neither stop the reply nor interrupt work; the pause they started is given back', () => {
    const r = playing();
    r.wiring.words({ turn: 3, text: 'From Cedar' });
    r.feedAll(repeat(ROOM, 100));
    expect(r.effects).toEqual(['pause', 'resume']);
  });

  test('three words of it heard back while the ferret works do not interrupt its work', () => {
    const r = playing({ working: true });
    r.wiring.words({ turn: 3, text: 'which hosts the chess club' });
    expect(r.effects).not.toContain('interruptWork');
    expect(r.effects).not.toContain('stop');
  });

  test.each([
    ['the line with a question of the person’s own', 'from Cedar but where do I park'],
    ['a bare stop', 'Stop.'],
    ['other words', 'actually change it'],
  ])('%s still stops the reply, with the same line known', (_name, text) => {
    const r = playing();
    r.wiring.words({ turn: 3, text });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a stop phrase the reply also said still stops it (review 3378, 2)', () => {
    const r = rig();
    r.wiring.spoken('Hold on while I check the build.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Hold on' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a correction with a changed value still stops it (review 3378, 1)', () => {
    const r = rig();
    r.wiring.spoken('Please switch to staging, then run the tests.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Please switch to production' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a replacement reply does not inherit the cut reply’s words (review 3378, 3)', () => {
    const r = rig();
    r.wiring.spoken('Close the window and the door, then lock up.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'stop' });
    // The cut reply's reader stops; a replacement about settings starts well within the echo tail.
    r.feedAll(repeat(ROOM, 5), { armed: false });
    r.wiring.spoken('Your settings are saved, and the theme is dark now.');
    r.feedAll(repeat(ROOM, 75));
    r.wiring.snapshot({ state: 'hearing', turn: 5, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 5, text: 'Close the window' });
    expect(r.effects).toEqual(['pause', 'stop', 'pause', 'stop']);
  });

  test('a near-miss of a name is a correction: it stops the reply, it does not just pause it', () => {
    const r = rig();
    r.wiring.spoken('Send the invite to Maria, then check your calendar.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Send the invite to Mario' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('switching to another reading starts a new reply with no inactive microphone unit between: the old words are not echo', () => {
    const r = rig();
    r.wiring.spoken('Close the window and the door, then lock up.');
    r.feedAll(repeat(ROOM, 20));
    // Read aloud switches: the old reading is flushed and the new one starts in the same call, so the reader stays armed.
    r.wiring.replyStarted();
    r.wiring.spoken('Your settings are saved, and the theme is dark now.');
    r.feedAll(repeat(ROOM, 20));
    r.wiring.snapshot({ state: 'hearing', turn: 5, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 5, text: 'Close the window' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a turn already in flight when the reading switched still sees the old reply’s words', () => {
    const r = rig();
    r.wiring.spoken('Close the window and the door, then lock up.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.replyStarted();
    r.wiring.spoken('Your settings are saved, and the theme is dark now.');
    r.wiring.words({ turn: 3, text: 'Close the window' });
    expect(r.effects).toEqual(['pause']);
  });

  test('three seconds after the reply stopped being read, the same words are no longer filtered', () => {
    const r = rig();
    r.wiring.spoken(LINE);
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    // The reply is over; the ferret is working. Words of turn 3 that look like the line are now the person's.
    r.feedAll(repeat(ROOM, 75), { armed: false, working: true });
    r.wiring.words({ turn: 3, text: 'which hosts the chess club' });
    expect(r.effects).toEqual(['interruptWork', 'stop']);
  });

  test('within the tail after the reply, the words are still its own', () => {
    const r = rig();
    r.wiring.spoken(LINE);
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(ROOM, 25), { armed: false, working: true });
    r.wiring.words({ turn: 3, text: 'which hosts the chess club' });
    expect(r.effects).toEqual([]);
  });
});

describe('delayed words of a turn said before the reply was heard never cut it (review 3358 fix1, 1)', () => {
  test('turn 3 opened before playback; its words, delivered after playback armed, neither stop nor pause the reply', () => {
    const r = rig();
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: 0 });
    // Its speech began a unit before the reply was first heard.
    r.feed(ROOM, { sounding: false });
    // The reply begins to play while turn 3 is still open; the microphone is quiet (the Chromium shape: no hush at sample zero).
    quietRoom(r);
    r.wiring.words({ turn: 3, text: 'please change the name' });
    r.wiring.words({ turn: 3, text: 'please change the name, stop' });
    expect(r.effects).toEqual([]);
    // A turn that opens over the reply still stops it.
    r.wiring.snapshot({ state: 'hearing', turn: 4, began: r.unit() });
    r.wiring.words({ turn: 4, text: 'Stop.' });
    expect(r.effects).toEqual(['stop']);
  });

  test('a turn that opens while the reader is active but before its first sound was said before anything was heard', () => {
    const r = rig();
    r.wiring.snapshot({ state: 'listening', turn: 2 });
    // The reader is active, the machine is still making the first sound: nothing is in the player.
    r.feedAll(repeat(ROOM, 75), { sounding: false });
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() - 10 });
    // Now the first sound plays; turn 3's words arrive late.
    r.feedAll(repeat(ROOM, 5));
    r.wiring.words({ turn: 3, text: 'actually change it' });
    expect(r.effects).toEqual([]);
  });

  test('sound before the reply’s first sound does not pause it: nothing is playing to pause', () => {
    const r = rig();
    r.feedAll(repeat(ROOM, 75), { sounding: false });
    r.feedAll(repeat(SPEECH, 10), { sounding: false });
    expect(r.effects).toEqual([]);
    // Once it plays, talking over it pauses it as always.
    r.feedAll(repeat(SPEECH, 10));
    expect(r.effects).toEqual(['pause']);
  });

  test('a gap between the reply’s lines does not move the start: a turn opened in the gap is still over the reply', () => {
    const r = rig();
    r.wiring.snapshot({ state: 'listening', turn: 2 });
    quietRoom(r);
    // Between two lines nothing is in the player for a moment; the person starts talking then.
    r.feedAll(repeat(ROOM, 5), { sounding: false });
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(ROOM, 5));
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects).toEqual(['stop']);
  });
});

describe('whose words count is decided on the audio timeline (review 3358 fix2, 1)', () => {
  test('280 ms of speech before the player had any sound, then silence: its turn told of 400 ms into playback never cuts it', () => {
    const r = rig();
    // The reader is active, nothing is in the player; the person says "please check the build" over the silence.
    r.feedAll(repeat(ROOM, 25), { sounding: false });
    const spoke = r.unit();
    r.feedAll(repeat(SPEECH, 7), { sounding: false });
    // The first sound plays; from here the microphone is quiet.
    r.feedAll(repeat(ROOM, 10));
    // 400 ms into playback the machine tells of turn 1, placed where its speech began, and its words follow.
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: spoke });
    r.wiring.words({ turn: 1, text: 'please check the build' });
    r.feedAll(repeat(ROOM, 50));
    r.wiring.words({ turn: 1, text: 'please check the build' });
    expect(r.effects).toEqual([]);
  });

  test('a turn whose speech began over the reply still cuts it, even when its news comes the moment playback starts', () => {
    const r = rig();
    r.feedAll(repeat(ROOM, 25), { sounding: false });
    r.feedAll(repeat(ROOM, 3));
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: r.unit() });
    r.feedAll(repeat(SPEECH, 7));
    r.wiring.words({ turn: 1, text: 'Stop.' });
    expect(r.effects).toEqual(['stop']);
  });
});

/**
 * NEVER WORSE THAN NO CANCELLER (review 3398 r3). Units as the page's canceller hands them over: `samples` cleaned, `raw` (only where
 * it changed them) the microphone before it, `echo` what it expects left. Each scene also goes, raw and with no echo claimed, through
 * a wiring with no canceller: the reply may pause only where that one does, and never later for a person.
 */
describe('barge-in with the canceller: never a pause the plain microphone would not make, never later', () => {
  interface CancelledUnit {
    readonly samples: Int16Array;
    readonly raw?: Int16Array;
    readonly echo: number;
  }
  /** Filtered: the canceller took `raw` down to `cleaned`. */
  const filtered = (cleaned: number, raw: number, echo: number): CancelledUnit => ({
    samples: level(cleaned),
    raw: level(raw),
    echo,
  });
  /** Passed through: the canceller left the unit as the microphone heard it. */
  const passed = (rms: number): CancelledUnit => ({ samples: level(rms), echo: 0 });
  const pausesOf = (units: readonly CancelledUnit[], cancel: boolean): number[] => {
    const pauses: number[] = [];
    let index = 0;
    const wiring = createBargeWiring({
      pause: () => void pauses.push(index),
      resume: () => undefined,
      stop: () => undefined,
      interruptWork: () => undefined,
    });
    for (; index < units.length; index += 1) {
      const { samples, raw, echo } = units[index] as CancelledUnit;
      if (cancel) wiring.unit(samples, true, false, true, echo, raw);
      else wiring.unit(raw ?? samples, true, false, true);
    }
    return pauses;
  };

  test('the path moves and the canceller stands aside: the echo it no longer takes out does not pause the reply', () => {
    // Three seconds the canceller took the echo (0.03) down to almost nothing; then the path moves and it passes the echo through.
    const units = [
      ...Array.from({ length: 75 }, () => filtered(0.001, 0.03, 0.001)),
      ...Array.from({ length: 50 }, () => passed(0.03)),
    ];
    expect(pausesOf(units, false)).toEqual([]);
    expect(pausesOf(units, true)).toEqual([]);
  });

  const history = Array.from({ length: 75 }, () => filtered(0.001, 0.01, 0.0005));
  test('a person talking over a faded reply: paused on the same unit as with no canceller, though it cleaned their first units', () => {
    // Their first 120 ms is cleaned below the bar (with the echo under it); their voice then sends the canceller out of the way.
    const onset = history.length;
    const units = [
      ...history,
      ...Array.from({ length: 3 }, () => filtered(0.005, 0.05, 0.001)),
      ...Array.from({ length: 20 }, () => passed(0.05)),
    ];
    const plain = pausesOf(units, false);
    expect(plain[0]).toBe(onset + 7);
    expect(pausesOf(units, true)[0]).toBe(plain[0] as number);
  });

  test('the same reply with the echo alone, the canceller taking it out: no pause, where the plain microphone pauses', () => {
    const units = [...history, ...Array.from({ length: 50 }, () => filtered(0.002, 0.05, 0.002))];
    expect(pausesOf(units, false).length).toBeGreaterThan(0);
    expect(pausesOf(units, true)).toEqual([]);
  });

  test('a person whose first units were cleaned, then passed through for ONE unit: paused on that unit, as with no canceller', () => {
    // The canceller takes part of their onset out and stands aside only on the unit the plain microphone fires on (review 3401).
    const onset = history.length;
    const units = [...history, ...Array.from({ length: 7 }, () => filtered(0.005, 0.05, 0.001)), passed(0.05)];
    expect(pausesOf(units, false)).toEqual([onset + 7]);
    expect(pausesOf(units, true)).toEqual([onset + 7]);
  });

  test('echo the canceller mostly takes out, passed through every fourth unit: no pause the plain microphone does not make', () => {
    const units = [
      ...history,
      ...Array.from({ length: 60 }, (_, index) => (index % 4 === 3 ? passed(0.05) : filtered(0.002, 0.05, 0.002))),
    ];
    const plain = pausesOf(units, false);
    const ours = pausesOf(units, true);
    expect(plain.length).toBeGreaterThan(0);
    expect(ours.length).toBeLessThanOrEqual(plain.length);
    for (const pause of ours) expect(plain).toContain(pause);
  });

  test('every pause with the canceller is on a unit the plain microphone pauses on, in each of these scenes', () => {
    const scenes = [
      [
        ...history,
        ...Array.from({ length: 40 }, (_, index) => (index < 10 ? filtered(0.04, 0.06, 0.002) : passed(0.06))),
      ],
      [
        ...history,
        ...Array.from({ length: 40 }, (_, index) => (index % 2 === 0 ? filtered(0.04, 0.05, 0.002) : passed(0.05))),
      ],
    ];
    for (const units of scenes) {
      const plain = pausesOf(units, false);
      for (const pause of pausesOf(units, true)) expect(plain).toContain(pause);
    }
  });
});

// ONE REAL WORD INTERRUPTS (`INTERRUPT_WORDS = 1`): the price of a one-word bar is that the reply's own sound must never come
// back as a word, so the reply played alone, through the page's canceller, must start nothing.
describe('one real word interrupts', () => {
  test('one real word stops the reply and, while the ferret works, interrupts its work once', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'No' });
    r.wiring.words({ turn: 3, text: 'No, Mario' });
    r.wiring.words({ turn: 3, text: 'No, Mario, not Maria' });
    expect(r.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
    expect(r.effects).toContain('stop');
  });

  test('words the text matcher reads as the reply heard back never Esc the work on one or two words, though the reply may still stop', () => {
    const r = rig();
    r.wiring.spoken('They depend on dense fur to keep warm in the water.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    // "dense for" is the reply misheard (not exact, so the exact check lets it through): echo to the matcher.
    r.wiring.words({ turn: 3, text: 'dense for' });
    expect(r.effects).not.toContain('interruptWork');
    // The reply path is exactly as before: two real words stop it.
    expect(r.effects).toContain('stop');
  });

  test('a real word of the person’s own, beside the echo, Escs the work on that word', () => {
    const r = rig();
    r.wiring.spoken('They depend on dense fur to keep warm in the water.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'Mario' });
    expect(r.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
  });

  test.each(['Mm-hm.', 'uh', 'um', 'yeah', 'uh-huh', 'okay, yeah'])('%p alone interrupts nothing', text => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
  });

  test('a word that is no backchannel but is the reply heard back does not interrupt; the person’s own word after it does', () => {
    const r = rig();
    r.wiring.spoken('…from Cedar Hall, which hosts the chess club.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'which hosts the chess' });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
    r.wiring.words({ turn: 3, text: 'which hosts the chess Mario' });
    expect(r.effects).toContain('interruptWork');
  });

  // COLD ONSET (review 3423 r1): the reply's own first word, heard back before the canceller found the delay. The audio-driven
  // gate for it (real Kokoro reply, real canceller, real Silero + Parakeet) is tests/realworld/barge-echo.realworld.test.ts.
  test('the reply’s own word alone (“Welcome.”) neither stops the reply nor Escs the work; a second real word does', () => {
    const r = rig();
    r.wiring.spoken('Welcome! I looked at the login page.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'Welcome.' });
    r.wiring.words({ turn: 3, text: 'uh, welcome' });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
    r.wiring.words({ turn: 3, text: 'Welcome, Mario' });
    expect(r.effects).toContain('stop');
    expect(r.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
  });

  test('a turn begun in the reply’s first 2 s of sound keeps the old bar: two real words stop it, three Esc the work', () => {
    const r = rig();
    r.wiring.spoken('Welcome! I looked at the login page.');
    // 1 s of the reply's sound, then speech: the canceller cannot have learned the echo yet.
    r.feedAll(repeat(ROOM, 25), { working: true });
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(ROOM, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'Mario' });
    expect(r.effects).not.toContain('stop');
    r.wiring.words({ turn: 3, text: 'I look' });
    expect(r.effects).toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
    // The reply is cut; the turn's final words come after it and are still of the cold start.
    r.feedAll(repeat(ROOM, 5), { working: true, armed: false });
    r.wiring.words({ turn: 3, text: 'I look' });
    expect(r.effects).not.toContain('interruptWork');
    r.wiring.words({ turn: 3, text: 'I look at the' });
    expect(r.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
    // After 2 s of sound, one word acts again.
    const warm = rig();
    warm.wiring.spoken('Welcome! I looked at the login page.');
    warm.feedAll(repeat(ROOM, 50), { working: true });
    warm.wiring.snapshot({ state: 'hearing', turn: 3, began: warm.unit() });
    warm.feedAll(repeat(ROOM, 10), { working: true });
    warm.wiring.words({ turn: 3, text: 'Mario' });
    expect(warm.effects).toContain('stop');
    expect(warm.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
  });

  test('a turn begun just after the canceller lost trust (it filtered, then passed the reply through) keeps the old bar', () => {
    const lost = (passedBefore: boolean) => {
      const r = rig();
      r.wiring.spoken('Welcome! I looked at the login page.');
      // 3 s of the reply filtered: the cold start is over.
      r.feedAll(repeat(ROOM, 75), { working: true, raw: SPEECH });
      // Trust lost: the reply's sound goes through as it was, and the recogniser writes it down as a word the reply did not say.
      if (passedBefore) r.feedAll(repeat(ROOM, 3), { working: true });
      r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
      r.feedAll(repeat(ROOM, 10), { working: true, raw: SPEECH });
      r.wiring.words({ turn: 3, text: "It's" });
      return r;
    };
    const passed = lost(true);
    expect(passed.effects).not.toContain('stop');
    expect(passed.effects).not.toContain('interruptWork');
    passed.wiring.words({ turn: 3, text: "It's a" });
    expect(passed.effects).toContain('stop');
    expect(passed.effects).not.toContain('interruptWork');
    // Still filtering when the speech began: one word acts.
    const filtering = lost(false);
    expect(filtering.effects).toContain('stop');
    expect(filtering.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
    // A canceller that never filtered this reply (headphones: no echo to take out) passes everything: one word acts.
    const none = rig();
    none.wiring.spoken('Welcome! I looked at the login page.');
    none.feedAll(repeat(ROOM, 75), { working: true });
    none.wiring.snapshot({ state: 'hearing', turn: 3, began: none.unit() });
    none.feedAll(repeat(ROOM, 10), { working: true });
    none.wiring.words({ turn: 3, text: 'Mario' });
    expect(none.effects).toContain('stop');
    expect(none.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
  });

  // THE REPLY BOUNDARY (review 3423 r2): a turn is judged on the reply it began over, and a replacement reply starts cold.
  test('a turn begun just after the canceller lost trust keeps the old bar after the next reply starts', () => {
    const r = rig();
    r.wiring.replyStarted();
    r.wiring.spoken('I looked at the login page.');
    r.feedAll(repeat(ROOM, 75), { working: true, raw: SPEECH });
    r.feed(ROOM, { working: true });
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: r.unit() });
    r.feedAll(repeat(ROOM, 10), { working: true, raw: SPEECH });
    r.wiring.words({ turn: 1, text: "It's" });
    expect(r.effects).toEqual([]);
    // The reply ends and the next one starts (its sound is filtered from its first unit): the same turn's words still wait.
    r.feed(ROOM, { working: true, armed: false });
    r.wiring.replyStarted();
    r.wiring.spoken('Here is what happened next.');
    r.feedAll(repeat(ROOM, 10), { working: true, raw: SPEECH });
    r.wiring.words({ turn: 1, text: "It's" });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
  });

  test('a replacement reply (the reader never stopped) starts cold: one word in its first half-second waits', () => {
    const r = rig();
    r.wiring.replyStarted();
    r.wiring.spoken('I looked at the login page.');
    r.feedAll(repeat(ROOM, 75), { working: true });
    // The reader switches readings: armed throughout, three units with no sound, then the replacement's sound.
    r.wiring.replyStarted();
    r.feedAll(repeat(ROOM, 3), { working: true, sounding: false });
    r.wiring.spoken('Here is what happened next.');
    r.feedAll(repeat(ROOM, 2), { working: true });
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: r.unit() });
    r.feedAll(repeat(ROOM, 10), { working: true });
    r.wiring.words({ turn: 1, text: 'Weather' });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
    // Its own warm, filtered sound earns the one-word bar back.
    r.feedAll(repeat(ROOM, 50), { working: true, raw: SPEECH });
    r.wiring.snapshot({ state: 'hearing', turn: 2, began: r.unit() });
    r.feedAll(repeat(ROOM, 10), { working: true, raw: SPEECH });
    r.wiring.words({ turn: 2, text: 'Mario' });
    expect(r.effects).toContain('stop');
    expect(r.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
  });

  test('one word the reply did not say still acts on one, and so does a stop word the reply did say', () => {
    const own = rig();
    own.wiring.spoken('Welcome! I looked at the login page.');
    quietRoom(own);
    own.wiring.snapshot({ state: 'hearing', turn: 3, began: own.unit() });
    own.feedAll(repeat(SPEECH, 10), { working: true });
    own.wiring.words({ turn: 3, text: 'Mario.' });
    expect(own.effects).toContain('stop');
    expect(own.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);

    const stop = rig();
    stop.wiring.spoken('Wait for the build, then look at the login page.');
    quietRoom(stop);
    stop.wiring.snapshot({ state: 'hearing', turn: 3, began: stop.unit() });
    stop.feedAll(repeat(SPEECH, 10), { working: true });
    stop.wiring.words({ turn: 3, text: 'Wait.' });
    expect(stop.effects).toContain('stop');
    expect(stop.effects.filter(effect => effect === 'interruptWork')).toHaveLength(1);
  });
});
