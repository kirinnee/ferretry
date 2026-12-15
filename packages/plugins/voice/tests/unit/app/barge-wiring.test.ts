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
type Feed = { armed?: boolean; working?: boolean; sounding?: boolean };

/** `echoActs`: the echo text check decides (off in the product, `ECHO_TEXT_ACTS`). */
function rig(echoActs = false) {
  const effects: Effect[] = [];
  const at: number[] = [];
  let units = 0;
  const note = (effect: Effect): void => {
    effects.push(effect);
    at.push(units);
  };
  const wiring = createBargeWiring(
    {
      pause: () => note('pause'),
      resume: () => note('resume'),
      stop: () => note('stop'),
      interruptWork: () => note('interruptWork'),
    },
    echoActs,
  );
  /** One unit of the microphone. */
  const feed = (samples: Int16Array, options: Feed = {}): void => {
    units += 1;
    const armed = options.armed ?? true;
    wiring.unit(samples, armed, options.working ?? false, options.sounding ?? armed);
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
  test('two real words stop the reply; the ferret is not working, so its work is untouched', () => {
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

  test('two real words stop a playing reply that never paused; a backchannel does not; the last turn’s late words do not', () => {
    const r = rig();
    // The person's turn 2 was just sent and the reply began; its final words are still arriving.
    r.wiring.snapshot({ state: 'listening', turn: 2, began: 0 });
    // Its speech began a unit before the reply was first heard.
    r.feed(ROOM, { sounding: false });
    quietRoom(r);
    r.wiring.words({ turn: 2, text: 'please change the name' });
    expect(r.effects).toEqual([]);
    // Turn 3 opens over the reply: "mm-hm" is no interruption, two real words are.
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

  test('three words while the ferret works interrupt its work (and stop the speech with it); two do not', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    // The ferret has been working since before the turn opened.
    r.feedAll(repeat(ROOM, 2), { working: true });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'change that' });
    expect(r.effects).toEqual(['pause', 'stop']);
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

// The product ships the echo check OFF (`ECHO_TEXT_ACTS`): the words heard back act like any other words.
describe('with the echo check off, the reply heard back acts like any words', () => {
  const LINE = '…from Cedar Hall, which hosts the chess club every Thursday evening.';
  const playing = (options: { working?: boolean } = {}) => {
    const r = rig();
    r.wiring.spoken(LINE);
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), options);
    return r;
  };

  test('two words of the line heard back stop the reply, as any two words do', () => {
    const r = playing();
    r.wiring.words({ turn: 3, text: 'From Cedar' });
    expect(r.effects).toContain('stop');
  });

  test('three words of it heard back while the ferret works interrupt its work', () => {
    const r = playing({ working: true });
    r.wiring.words({ turn: 3, text: 'which hosts the chess club' });
    expect(r.effects).toContain('interruptWork');
  });

  test('echo with the person in it is read whole: the person’s one word does not shrink what counts', () => {
    const r = playing();
    r.wiring.words({ turn: 3, text: 'from Cedar Hall which hosts the chess club. Mario' });
    expect(r.effects).toContain('stop');
  });
});

// The reply's own words coming back through the microphone (voice echo fix), with `ECHO_TEXT_ACTS` turned on for the test: what
// the check WOULD do. Every line is invented.
describe('with the echo check on, the reply heard back decides nothing', () => {
  const LINE = '…from Cedar Hall, which hosts the chess club every Thursday evening.';
  /** The reply is playing and its line is known; turn 3 opened over it and the person's voice units are in. */
  const playing = (options: { working?: boolean } = {}) => {
    const r = rig(true);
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

  test('misheard echo of the line decides nothing: the reply is neither stopped nor is the work interrupted', () => {
    const r = playing({ working: true });
    // "hosts" heard as "host", "chess club" as "chest club", "every" lost: still the line.
    r.wiring.words({ turn: 3, text: 'which host the chest club Thursday evening' });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
  });

  test('echo with the person in it stops the reply on the person’s words alone', () => {
    const r = playing();
    r.wiring.words({ turn: 3, text: 'from Cedar Hall which hosts the chess club. Wait, no. every Thursday evening' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('echo with one word of the person’s in it decides on that word alone: one real word does not stop the reply', () => {
    // The whole heard text holds eight real words and would stop it; the person's own is one ("Mario"), which does not.
    const r = playing({ working: true });
    r.wiring.words({ turn: 3, text: 'from Cedar Hall which hosts the chess club. Mario' });
    expect(r.effects).not.toContain('stop');
    expect(r.effects).not.toContain('interruptWork');
  });

  test('the same words revised again (the page reuses the last comparison) decide the same', () => {
    const r = playing();
    const text = 'from Cedar Hall which hosts the chess club. Wait, no. every Thursday evening';
    r.wiring.words({ turn: 3, text });
    r.wiring.words({ turn: 3, text });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a stop phrase the reply also said still stops it (review 3378, 2)', () => {
    const r = rig(true);
    r.wiring.spoken('Hold on while I check the build.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Hold on, use the other file' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a correction with a changed value still stops it (review 3378, 1)', () => {
    const r = rig(true);
    r.wiring.spoken('Please switch to staging, then run the tests.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Please switch to production' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('a replacement reply does not inherit the cut reply’s words (review 3378, 3)', () => {
    const r = rig(true);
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
    const r = rig(true);
    r.wiring.spoken('Send the invite to Maria, then check your calendar.');
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 3, text: 'Send the invite to Mario' });
    expect(r.effects).toEqual(['pause', 'stop']);
  });

  test('switching to another reading starts a new reply with no inactive microphone unit between: the old words are not echo', () => {
    const r = rig(true);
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
    const r = rig(true);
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
    const r = rig(true);
    r.wiring.spoken(LINE);
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    // The reply is over; the ferret is working. Words of turn 3 that look like the line are now the person's.
    r.feedAll(repeat(ROOM, 75), { armed: false, working: true });
    r.wiring.words({ turn: 3, text: 'which hosts the chess club' });
    expect(r.effects).toEqual(['interruptWork', 'stop']);
  });

  test('within the tail after the reply, the words are still its own', () => {
    const r = rig(true);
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
