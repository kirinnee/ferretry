import { describe, expect, test } from 'bun:test';
import { type SampleCut, UNIT_MS, UNIT_SAMPLES } from '../../../contract/index.ts';
import { createBargeWiring, UNKNOWN_LATE_MS } from '../../../app/lib/voice-mode/barge-wiring.ts';
import { lateMs } from '../../../app/lib/voice-mode/playback-late.ts';
import { createVoiceOutput, forgetVoiceOutput, unlockVoiceOutput } from '../../../app/lib/stream/media-output.ts';
import { createReplyPlayer } from '../../../app/lib/stream/reply-player.ts';

/**
 * THE NOISE FIXTURES (voice noise plan, N1): a cough, typing and a fan switching on go through the REAL detector, the pause-confirm
 * machine and speech-wins, with the machine's words absent (a noise has none). Each must pause the reply and then give it back, with
 * no stop, no interrupt of the ferret's work, and nothing said to the machine (the only effects are the four the panel carries out).
 * The shapes are the synthetic ones of the plan's measurement (§1.3): they show which SHAPES trip the loudness rule, not room rates.
 */

type Effect = 'pause' | 'resume' | 'stop' | 'retire' | 'interruptWork';
/** `armed`: the reader is active. `sounding`: its sound is in the player (defaults to `armed`). */
/** `raw`: the microphone before the canceller, given only where the canceller changed the unit (it filtered it). */
/** `late`: how late the place may be (`lateMs`, the canceller's measured delay); 0 unless given: measured at nothing. */
type Feed = {
  armed?: boolean;
  working?: boolean;
  sounding?: boolean;
  raw?: Int16Array;
  place?: SampleCut;
  late?: number;
};

function rig() {
  const effects: Effect[] = [];
  /** Every final revision that decided nothing over a playing reply, and why. */
  const notActed: { turn: number; why: string }[] = [];
  /** The turn each stop names: the spoken turn whose words stopped the reply, or none when sound alone did. */
  const stops: (number | undefined)[] = [];
  const at: number[] = [];
  let units = 0;
  /** Where the person's ears are in the reply (the player's audible place): moves one unit on with every unit fed, once placed. */
  let cut: SampleCut | undefined;
  let paused = false;
  const note = (effect: Effect): void => {
    effects.push(effect);
    at.push(units);
  };
  const wiring = createBargeWiring({
    pause: () => note('pause'),
    resume: () => note('resume'),
    stop: turn => {
      note('stop');
      stops.push(turn);
    },
    retire: () => note('retire'),
    interruptWork: () => note('interruptWork'),
    notActed: (turn, why) => notActed.push({ turn, why }),
  });
  /** One unit of the microphone. */
  const feed = (samples: Int16Array, options: Feed = {}): void => {
    units += 1;
    const armed = options.armed ?? true;
    // The place is what the player said when the unit was CAPTURED: a paused reply has none.
    const stamp = options.place !== undefined ? options.place : paused ? undefined : cut;
    wiring.unit(
      samples,
      armed,
      options.working ?? false,
      options.sounding ?? armed,
      0,
      options.raw,
      stamp,
      options.late ?? 0,
    );
    if (cut !== undefined) cut = { id: cut.id, samples: cut.samples + UNIT_SAMPLES };
  };
  /** The reply's line `id` is said word by word, 400 ms a word (each word of `text` starts at 400 ms times its place). */
  const speak = (text: string, id = 1, starts?: readonly number[]): void =>
    wiring.spoken(text, {
      id,
      offset: 0,
      text,
      wordsMs: starts ?? (text.match(/\S+/gu) ?? []).map((_word, index) => index * 400),
    });
  /** The ears are `ms` into line `id` from the next unit on. */
  const place = (ms: number, id = 1): void => {
    cut = { id, samples: Math.round(ms * 16) };
  };
  const feedAll = (units_: readonly Int16Array[], options?: Feed): void => {
    for (const each of units_) feed(each, options);
  };
  // `units` is also the number of the next microphone unit: the count the machine places a turn's `began` on.
  return {
    effects,
    notActed,
    stops,
    at,
    wiring,
    feed,
    feedAll,
    speak,
    place,
    setPaused: (on: boolean) => {
      paused = on;
    },
    ms: () => units * UNIT_MS,
    unit: () => units,
  };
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
    expect(r.stops).toEqual([3]); // the stop names the turn whose words made it, so the machine ties its "wait" to THIS stop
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
    // The machine's turn is still open over the reply (owner 2026-12-24): the pause holds, however long the quiet.
    expect(r.effects).toEqual(['pause']);
    // The machine drops it as a backchannel: the reply is given back at once.
    r.wiring.snapshot({
      state: 'listening',
      turn: 3,
      began: 0,
      last: { turn: 3, outcome: 'dropped', code: 'backchannel' },
    });
    expect(r.effects).toEqual(['pause', 'resume']);
  });

  test('a turn the machine SENT stops the old answer for good, also a one-word turn (owner 2026-12-24); a quiet slow turn never lets it come back first', () => {
    const r = rig();
    quietRoom(r);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    // One real word is no stop on its own: the reply is only paused, and stays paused through a long quiet.
    r.wiring.words({ turn: 3, text: 'Banana.' });
    r.feedAll(repeat(ROOM, 400));
    expect(r.effects).toEqual(['pause']);
    r.wiring.snapshot({ state: 'listening', turn: 3, began: 0, last: { turn: 3, outcome: 'sent', sendId: 's:3' } });
    expect(r.effects).toEqual(['pause', 'retire']);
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
    expect(r.effects).toEqual(['pause']);
    // The machine judges the turn the reply's own echo and drops it: the pause is given back.
    r.wiring.snapshot({ state: 'listening', turn: 3, began: 0, last: { turn: 3, outcome: 'dropped', code: 'echo' } });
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

  test('a stop phrase the reply also said does not count (review 3423 fix 4; was review 3378, 2); two words of the person’s own do', () => {
    const r = rig();
    r.speak('Hold on while I check the build.');
    quietRoom(r);
    r.place(0);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 20));
    r.wiring.words({ turn: 3, text: 'Hold on' });
    expect(r.effects).toEqual(['pause']);
    r.wiring.words({ turn: 3, text: 'Hold on, use staging' });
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
      retire: () => undefined,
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

// REVIEW 3423 FIX 4: one word acts only when it is a stop word (`contract/backchannel.ts`), and never when the reply itself is
// saying it. Every other word keeps the bar: two real words stop the reply, three interrupt the work.
describe('one word acts only as a stop word the reply is not saying', () => {
  /** The reply is playing its line, the ferret works, and turn 3 opened over the reply with the person's voice units in. */
  const over = (line = 'I looked at the login page and found the bug.', saidAtMs?: number, speechMs = 400) => {
    const r = rig();
    r.speak(line);
    quietRoom(r);
    if (saidAtMs !== undefined) {
      // The ears were up to a second into the line before the turn began, so what was audible just before it is known too.
      const lead = Math.min(saidAtMs, 1_000);
      r.place(saidAtMs - lead);
      r.feedAll(repeat(ROOM, lead / UNIT_MS), { working: true });
    }
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, speechMs / UNIT_MS), { working: true });
    return r;
  };
  const escs = (r: ReturnType<typeof rig>): number => r.effects.filter(effect => effect === 'interruptWork').length;

  test.each(['Stop.', 'wait', 'Hold on', 'No.', 'cancel', 'pause', 'shut up'])(
    '%p alone stops the reply and interrupts the work once',
    text => {
      const r = over();
      r.wiring.words({ turn: 3, text });
      r.wiring.words({ turn: 3, text });
      expect(r.effects).toContain('stop');
      expect(new Set(r.stops)).toEqual(new Set([3])); // speech wins names the turn too
      expect(escs(r)).toBe(1);
    },
  );

  test.each(['Mario', "It's", 'Weather'])(
    '%p alone (no stop word) neither stops the reply nor interrupts the work',
    text => {
      const r = over();
      r.wiring.words({ turn: 3, text });
      expect(r.effects).toEqual(['pause']);
    },
  );

  test('a word that is no stop word needs the bar: two real words stop the reply, three interrupt the work', () => {
    const r = over();
    r.wiring.words({ turn: 3, text: 'I know.' });
    expect(r.effects).toEqual(['pause', 'stop']);
    r.wiring.words({ turn: 3, text: 'Mario, use staging' });
    expect(r.effects).toEqual(['pause', 'stop', 'interruptWork', 'stop']);
  });

  test.each([
    ['“no” in the reply', 'No, the login page is fine.', 'No.', 0, 400],
    ['“wait” in the reply', 'Wait for the build, then look at the login page.', 'Wait.', 0, 400],
    [
      '“stop” in the reply, heard with its neighbours for as long as it says them',
      'I will stop the server and restart it.',
      'stop the server',
      800,
      1_200,
    ],
  ])('a stop word the reply is saying (%s) at that moment counts for nothing', (_name, line, text, atMs, speechMs) => {
    const r = over(line, atMs, speechMs);
    r.wiring.words({ turn: 3, text });
    expect(r.effects).toEqual(['pause']);
  });

  // The window (3423's rule was "anywhere in the reply's text", which lost a person's "Stop." to a story full of stop and wait).
  const STORY = 'go stop now and then walk to the gate and wait here';
  test.each([
    ['said as the turn began', 400, false],
    ['said 0.2 s before the turn began (the loop and the start’s estimate)', 600, false],
    ['said 1 s before the turn began', 1_800, true],
    ['said 2.8 s earlier', 3_200, true],
  ])('"Stop." over a reply that says "stop" in its text, %s', (_name, atMs, counts) => {
    const r = over(STORY, Math.max(0, atMs));
    r.wiring.words({ turn: 3, text: 'Stop.' });
    expect(r.effects.includes('stop')).toBe(counts);
  });

  test('"Wait." counts when the reply says "wait" 3 s from the moment it was spoken, and not when it says it then', () => {
    const later = over('walk to the gate and then go on and wait here', 0);
    later.wiring.words({ turn: 3, text: 'Wait.' });
    expect(later.effects).toContain('stop');
    const now = over('walk to the gate and then go on and wait here', 3_600);
    now.wiring.words({ turn: 3, text: 'Wait.' });
    expect(now.effects).toEqual(['pause']);
  });

  test('a reply that is not placed (no timings or no player position) hides no stop word', () => {
    const r = over('No, the login page is fine.');
    r.wiring.words({ turn: 3, text: 'No.' });
    expect(r.effects).toContain('stop');
  });

  test('a paused reply says nothing: its frozen word hides no stop word', () => {
    const r = rig();
    r.speak('No, the login page is fine.');
    quietRoom(r);
    r.place(0);
    r.setPaused(true);
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10), { working: true });
    r.wiring.words({ turn: 3, text: 'No.' });
    expect(r.effects).toContain('stop');
  });

  test('a turn that is not wholly the reply is the person’s, the reply’s own stop word in it included (3454 fix 2)', () => {
    const r = over('No, the login page is fine.', 0);
    // "use staging" was never the reply's, so the whole turn is the person's: judged as any words are (a stop word in it).
    r.wiring.words({ turn: 3, text: 'No, use staging' });
    expect(r.effects).toEqual(['pause', 'stop', 'interruptWork', 'stop']);
  });

  test('two words of the person’s own with no stop word keep the bar: they stop the reply, three interrupt the work', () => {
    const r = over('No, the login page is fine.', 0);
    r.wiring.words({ turn: 3, text: 'use staging' });
    expect(r.effects).toEqual(['pause', 'stop']);
    r.wiring.words({ turn: 3, text: 'use staging please' });
    expect(escs(r)).toBe(1);
  });

  test.each(['Mm-hm.', 'uh', 'um', 'yeah', 'uh-huh', 'okay, yeah'])('%p alone interrupts nothing', text => {
    const r = over();
    r.wiring.words({ turn: 3, text });
    expect(r.effects).toEqual(['pause']);
  });

  // The two reply-boundary probes of review 3423 r2 (a one-word echo after the canceller lost trust, and in a replacement reply).
  test('after the canceller lost trust, one echo word ("It\'s") does nothing, even once the next reply starts', () => {
    const r = rig();
    r.wiring.replyStarted();
    r.wiring.spoken('I looked at the login page.');
    r.feedAll(repeat(ROOM, 75), { working: true, raw: SPEECH });
    r.feed(ROOM, { working: true });
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: r.unit() });
    r.feedAll(repeat(ROOM, 10), { working: true, raw: SPEECH });
    r.wiring.words({ turn: 1, text: "It's" });
    r.feed(ROOM, { working: true, armed: false });
    r.wiring.replyStarted();
    r.wiring.spoken('Here is what happened next.');
    r.feedAll(repeat(ROOM, 10), { working: true, raw: SPEECH });
    r.wiring.words({ turn: 1, text: "It's" });
    expect(r.effects).toEqual([]);
  });

  test('one echo word ("Weather") in a replacement reply’s first half-second does nothing', () => {
    const r = rig();
    r.wiring.replyStarted();
    r.wiring.spoken('I looked at the login page.');
    r.feedAll(repeat(ROOM, 75), { working: true });
    r.wiring.replyStarted();
    r.feedAll(repeat(ROOM, 3), { working: true, sounding: false });
    r.wiring.spoken('Here is what happened next.');
    r.feedAll(repeat(ROOM, 2), { working: true });
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: r.unit() });
    r.feedAll(repeat(ROOM, 10), { working: true });
    r.wiring.words({ turn: 1, text: 'Weather' });
    expect(r.effects).toEqual([]);
  });
});

describe('the reply’s stop words count only while its sound is heard (review 3423 r3)', () => {
  test('a finished live line’s "Wait" does not hide a real "Wait" 3 s later while the next line is queued and silent', () => {
    const r = rig();
    // A live line says "Wait. I am checking." and finishes; one unit with no reader.
    r.speak('Wait. I am checking.');
    r.place(0);
    r.feedAll(repeat(ROOM, 5), { working: true });
    r.feed(ROOM, { working: true, armed: false });
    // The next live line is queued: the reader is active, but no sound or caption of it has arrived for 3 s.
    r.feedAll(repeat(ROOM, 75), { working: true, sounding: false });
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: r.unit() });
    r.wiring.words({ turn: 1, text: 'Wait.' });
    expect(r.effects).toEqual(['interruptWork', 'stop']);
  });

  test('the reply saying "wait" right now still hides the person’s "Wait"', () => {
    const r = rig();
    r.speak('Wait. I am checking.');
    r.place(0);
    r.feedAll(repeat(ROOM, 5), { working: true });
    r.wiring.snapshot({ state: 'hearing', turn: 1, began: r.unit() });
    r.feedAll(repeat(ROOM, 10), { working: true });
    r.wiring.words({ turn: 1, text: 'Wait.' });
    expect(r.effects).toEqual([]);
  });
});

// 3454 fix 1: the replays the first review round ran, and the residuals the second named. The reply is said word by word at the
// starts given (`speak`'s `starts`), the ears move with the units, and each unit carries the place it was CAPTURED at.
describe('a stop word is the reply’s own only at its moment (3454 fix 1)', () => {
  /** Reply `line` from 0 ms; the room is quiet for `lead` ms, then `speech` ms of the person's voice (turn 3 began there), then quiet. */
  const scene = (opts: {
    line: string;
    starts?: readonly number[];
    lead: number;
    speech: number;
    text?: string;
    placed?: boolean;
    working?: boolean;
  }) => {
    const r = rig();
    r.speak(opts.line, 1, opts.starts);
    quietRoom(r);
    r.place(0);
    const working = opts.working ?? false;
    r.feedAll(repeat(ROOM, opts.lead / UNIT_MS), { working });
    if (opts.placed !== false) r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, opts.speech / UNIT_MS), { working });
    r.feedAll(repeat(ROOM, 5), { working });
    if (opts.text !== undefined) r.wiring.words({ turn: 3, text: opts.text });
    return r;
  };
  const acted = (r: ReturnType<typeof rig>): boolean =>
    r.effects.includes('stop') || r.effects.includes('interruptWork');

  test('a lone human “Stop” at 1.4 s counts although the reply says “stop” at 2.2 s (the two moments are 0.8 s apart)', () => {
    const r = scene({
      line: 'one two three four five stop six',
      starts: [0, 400, 800, 1_200, 1_600, 2_200, 2_700],
      lead: 1_400,
      speech: 400,
      text: 'Stop.',
    });
    expect(r.effects).toContain('stop');
  });

  test('the same “Stop” over the reply’s own “stop” (one moment) is the reply coming back', () => {
    const r = scene({
      line: 'one two three four five stop six',
      starts: [0, 400, 800, 1_200, 1_600, 2_200, 2_700],
      lead: 2_300,
      speech: 400,
      text: 'Stop.',
    });
    expect(acted(r)).toBe(false);
  });

  test('an exact echo of a long line through its “stop” (240 ms a word, the same transcript) neither cuts nor interrupts', () => {
    const line = 'we can run the small check one more time then stop and look again';
    const starts = line.split(' ').map((_word, index) => index * 240);
    const text = 'we can run the small check one more time then stop';
    const r = scene({ line, starts, lead: 120, speech: 2_680, text, working: true });
    expect(acted(r)).toBe(false);
  });

  test('a long echo whose stop word falls where the reply, said slowly, says it neither cuts nor interrupts (index drift)', () => {
    const line = 'we will look at the build and then stop and wait for you';
    const starts = line.split(' ').map((_word, index) => index * 600);
    const r = scene({ line, starts, lead: 40, speech: 0, working: true });
    // Speech as it comes: each word loud, a short dip between words (the room's floor stays the room's).
    for (const _word of starts) {
      r.feedAll(repeat(SPEECH, 10), { working: true });
      r.feedAll(repeat(ROOM, 5), { working: true });
    }
    r.wiring.words({ turn: 3, text: line });
    expect(acted(r)).toBe(false);
  });

  test('a turn the machine has not placed has no moment to be the reply’s: its stop word counts (no began; fails toward stopping)', () => {
    const line = 'we can run the small check one more time then stop and look again';
    const starts = line.split(' ').map((_word, index) => index * 240);
    const text = 'we can run the small check one more time then stop';
    const r = scene({ line, starts, lead: 120, speech: 2_680, text, working: true, placed: false });
    expect(r.effects).toContain('stop');
  });

  test('“um uh hmm stop”: a real “stop” 1 s after the reply’s own “stop” counts', () => {
    const r = scene({
      line: 'one two three stop five six seven eight nine',
      starts: [0, 400, 800, 1_200, 1_600, 2_000, 2_400, 2_800, 3_200],
      lead: 200,
      speech: 2_700,
      text: 'um uh hmm stop',
    });
    expect(r.effects).toContain('stop');
  });
});

// 3454 fix 2: ONE text rule. A turn with a stop word is the reply's own only if every word of it but a hesitation is, in order,
// among the words the reply was audibly saying from 0.2 s before the turn's start to its last loud unit. These are the replays of
// review rounds 1 and 2 (`/tmp/ferretry-3454-r2-replay.ts`, unit for unit): each scene's effects, on base 997163a58d and here.
describe('a stop-word turn is the reply’s only when the whole turn is what it was audibly saying (3454 fix 2)', () => {
  type Span = readonly [from: number, to: number, rms?: number];
  interface Scene {
    readonly line: string;
    readonly starts?: readonly number[];
    readonly speech: readonly Span[];
    readonly text: string;
    readonly until?: number;
    readonly paused?: readonly Span[];
    /** How late the place may be (`unit`'s `late`); 0 unless given (a reported latency, nothing measured). */
    readonly late?: number;
  }
  /** Plays `scene` unit by unit from 3 s before the reply (the room learned), the turn placed at its first speech; its effects. */
  const play = (scene: Scene): string[] => {
    const effects: string[] = [];
    let at = -3_000;
    const note = (name: string) => () => effects.push(name);
    const wiring = createBargeWiring({
      pause: note('pause'),
      resume: note('resume'),
      stop: note('stop'),
      retire: note('retire'),
      interruptWork: note('interruptWork'),
    });
    const starts = scene.starts ?? scene.line.split(' ').map((_word, index) => index * 400);
    wiring.spoken(scene.line, { id: 1, offset: 0, text: scene.line, wordsMs: [...starts] });
    const inside = (spans: readonly Span[]) => spans.find(([from, to]) => at >= from && at < to);
    const began = scene.speech[0]?.[0] ?? 0;
    const end = scene.until ?? (scene.speech.at(-1)?.[1] ?? 0) + 200;
    let replyMs = 0;
    for (; at < end; at += UNIT_MS) {
      if (at === began) wiring.snapshot({ state: 'hearing', turn: 3, began: (at + 3_000) / UNIT_MS });
      const speech = inside(scene.speech);
      const paused = inside(scene.paused ?? []) !== undefined;
      const place = at < 0 || paused ? undefined : { id: 1, samples: (replyMs * 16_000) / 1_000 };
      const pcm = level(speech === undefined ? 0.003 : (speech[2] ?? 0.1));
      wiring.unit(pcm, true, true, true, 0, undefined, place, 'late' in scene ? scene.late : 0);
      if (at >= 0 && !paused) replyMs += UNIT_MS;
    }
    wiring.words({ turn: 3, text: scene.text });
    return effects;
  };
  const CUT = ['stop', 'interruptWork', 'stop'];
  test.each<[string, Scene, readonly string[]]>([
    // Review 1: a lone "Stop" 0.8 s before the reply says "stop" is the person (the reply's word is after the turn's end).
    [
      'r1: lone “Stop” at 1.4 s, the reply’s “stop” at 2.2 s',
      {
        line: 'one two three four five stop six',
        starts: [0, 400, 800, 1_200, 1_600, 2_200, 2_700],
        speech: [[1_400, 1_800]],
        text: 'Stop.',
        until: 2_440,
      },
      ['pause', ...CUT],
    ],
    [
      'r1: the exact echo of a fast line through its “stop” is the reply',
      {
        line: 'we can run the small check one more time then stop and look again',
        starts: Array.from({ length: 14 }, (_word, index) => index * 240),
        speech: [[120, 2_800]],
        text: 'we can run the small check one more time then stop',
      },
      ['pause'],
    ],
    [
      'r1: “um uh hmm stop” (hmm is not a hesitation the reply said) is the person',
      {
        line: 'one two three stop five six seven eight nine',
        starts: [0, 400, 800, 1_200, 1_600, 2_000, 2_400, 2_800, 3_200],
        speech: [[200, 2_800]],
        text: 'um uh hmm stop',
      },
      ['pause', ...CUT],
    ],
    // Review 2, finding 3: the reply says "stop" inside the turn's own time, so text cannot tell whose "stop" was heard. Base too.
    [
      'r2.3: “um” then “stop” 0.6 s after the reply’s “stop”, in one turn (a known limit, as base)',
      {
        line: 'one two three stop five six seven eight nine',
        starts: [0, 400, 800, 1_200, 1_560, 1_960, 2_360, 2_760, 3_160],
        speech: [
          [1_280, 1_440],
          [2_200, 2_440],
        ],
        text: 'um stop',
      },
      [],
    ],
    [
      '“Stop” over the reply’s own “stop” is the reply',
      {
        line: 'one two three four five stop six',
        starts: [0, 400, 800, 1_200, 1_600, 2_200, 2_700],
        speech: [[2_280, 2_680]],
        text: 'Stop.',
      },
      ['pause'],
    ],
    // Review 2, finding 1: a shared word never swallows a different command.
    [
      'r2.1: “Hold on.” over “carry on with”',
      { line: 'we will carry on with the task', speech: [[1_240, 1_520]], text: 'Hold on.' },
      CUT,
    ],
    [
      'r2.1: “Shut up.” over “please look up”',
      { line: 'please look up at the stars', speech: [[840, 1_120]], text: 'Shut up.' },
      CUT,
    ],
    [
      'r2.1: “Stop. Wait.” over a reply saying just “stop”',
      { line: 'one two three stop four five', speech: [[1_240, 1_520]], text: 'Stop. Wait.' },
      CUT,
    ],
    [
      'a paused reply: “Stop” 0.1 s after the reply’s “stop” is in the window (as base)',
      {
        line: 'we should stop then stop again',
        starts: [0, 160, 320, 600, 1_000, 1_400],
        speech: [[720, 1_320]],
        text: 'Stop.',
        paused: [[600, 1_480]],
        until: 1_880,
      },
      ['pause'],
    ],
    // Review 2, finding 2: a filler-led exact echo is the reply: no cut and no interrupt.
    [
      'r2.2: the exact short echo “Okay, stop.”',
      {
        line: 'Okay, stop. We can check another time',
        starts: [0, 800, 1_160, 1_360, 1_560, 1_840, 2_180],
        speech: [
          [120, 360],
          [840, 1_080],
        ],
        text: 'Okay, stop.',
      },
      [],
    ],
    [
      '“Stop” at 1 s over a reply with no stop word',
      { line: 'welcome to this example about an ordinary day', speech: [[1_000, 1_480]], text: 'Stop.' },
      ['pause', ...CUT],
    ],
    [
      'a soft “Stop” at 1 s (never loud on the page)',
      { line: 'welcome to this example about an ordinary day', speech: [[1_000, 1_480, 0.005]], text: 'Stop.' },
      CUT,
    ],
    // The regression this PR fixes: the reply's "stop" and "wait" a few seconds before never hide the person's.
    [
      'the reply’s “stop” 3 s before the person’s “Stop.”',
      { line: 'go stop now and then walk to the gate and on', speech: [[3_400, 3_800]], text: 'Stop.' },
      ['pause', ...CUT],
    ],
    // The rig's sw-wait cell: the person's "Wait." starts 0.3 s after the reply's own "wait," handed over to its next word.
    [
      'the reply’s “wait,” ended 0.3 s before the person’s “Wait.”',
      {
        line: 'then wait, and look back at her',
        starts: [0, 260, 560, 760, 1_000, 1_240, 1_400],
        speech: [[860, 1_260]],
        text: 'Wait.',
      },
      ['pause', 'interruptWork', 'stop'],
    ],
  ])('%s', (_name, scene, effects) => {
    expect(play(scene)).toEqual([...effects]);
  });

  test('a person whose “Stop” fell on the reply’s own is heard when they say it again while it is paused', () => {
    const scene: Scene = {
      line: 'one two three four five stop six seven',
      starts: [0, 400, 800, 1_200, 1_600, 2_200, 2_700, 3_100],
      speech: [[2_280, 2_680]],
      text: 'Stop.',
      paused: [[2_680, 5_000]],
      until: 2_800,
    };
    expect(play(scene)).toEqual(['pause']);
    // The re-said "Stop" is a new turn while the reply is paused: nothing audible in its window, so it counts.
    expect(play({ ...scene, speech: [[3_400, 3_800]], until: undefined })).toEqual(['pause', ...CUT]);
  });
});

// 3454 fix 3 (review r3): a stop PHRASE is the reply's only as a phrase, and the window reaches back over the playback delay the
// player's clock does not hold. The scenes are `/tmp/ferretry-3454-r3-extra-replay.ts`'s, through the REAL player and the media
// element route: the place each unit carries is `player.position()`, the echo arrives `speakerDelay + captureDelay` after the
// sound was scheduled, and `late` is what the panel would hand the wiring (`lateMs`: the canceller's measured delay, if any).
describe('a stop phrase is matched as a phrase, and the window covers the real playback delay (3454 fix 3)', () => {
  interface Scene {
    readonly outputLatencyMs?: number;
    readonly speakerDelay: number;
    readonly captureDelay?: number;
    readonly line?: string;
    readonly starts?: readonly number[];
    readonly speech?: readonly [number, number];
    readonly text?: string;
    /** What the panel hands the wiring; left out, the wiring is not told (`UNKNOWN_LATE_MS`). */
    readonly late?: number;
    /**
     * The microphone's capture block (ms; 2,048 samples at 16 kHz is 128): every unit of one block carries the place the player said
     * at the block's start (`mic-source.ts`). Left out, each 40 ms unit is placed on its own.
     */
    readonly blockMs?: number;
  }
  const play = async (scene: Scene): Promise<string[]> => {
    let clockSeconds = 3;
    let scheduledAt = 0;
    const destination = { stream: {} };
    const element = {
      srcObject: undefined as unknown,
      paused: false,
      setAttribute() {},
      play: async () => {},
      pause() {},
    };
    const context = {
      get currentTime() {
        return clockSeconds;
      },
      get outputLatency() {
        return scene.outputLatencyMs === undefined ? undefined : scene.outputLatencyMs / 1000;
      },
      state: 'running',
      destination: {},
      createMediaStreamDestination: () => destination,
      createBuffer: () => ({ copyToChannel() {}, duration: 3 }),
      createBufferSource: () => ({
        buffer: undefined as unknown,
        onended: null,
        connect(out: unknown) {
          if (out !== destination) throw new Error('the reply did not use the media element route');
        },
        start(at: number) {
          scheduledAt = at;
        },
        stop() {},
      }),
      createOscillator: () => {
        throw new Error('no earcon here');
      },
      createGain: () => {
        throw new Error('no earcon here');
      },
      resume: async () => {},
      close: async () => {},
    };
    const output = createVoiceOutput({ createContext: () => context as never, createElement: () => element });
    if (output === null) throw new Error('no output');
    output.start();
    const player = createReplyPlayer(output.context, async () => ({
      engine: 'wasm' as const,
      decode: async () => new Float32Array(3 * 16_000),
      close() {},
    }));
    player.play([Uint8Array.of(1)], 3 * 16_000, 1);
    for (let index = 0; scheduledAt === 0 && index < 20; index += 1) await Promise.resolve();
    if (scheduledAt === 0) throw new Error('the player scheduled nothing');
    const effects: string[] = [];
    const note = (name: string) => () => effects.push(name);
    const wiring = createBargeWiring({
      pause: note('pause'),
      resume: note('resume'),
      stop: note('stop'),
      retire: note('retire'),
      interruptWork: note('interruptWork'),
    });
    // The reply's "stop" sounds at 1,200-1,360 ms; its echo is heard that much later.
    const echoStart = Math.ceil((1_200 + scene.speakerDelay + (scene.captureDelay ?? 0)) / UNIT_MS) * UNIT_MS;
    const [start, end] = scene.speech ?? [echoStart, echoStart + 160];
    const line = scene.line ?? 'one two three stop four five';
    const starts = scene.starts ?? [0, 400, 800, 1_200, 1_360, 1_800];
    const speech = level(scene.speech === undefined ? 0.1 : 0.005);
    for (let at = -3_000; at < end + 240; at += UNIT_MS) {
      const present = at >= 0;
      const stamp =
        scene.blockMs === undefined || at < 0
          ? at
          : Math.floor(at / scene.blockMs) * scene.blockMs + (scene.outputLatencyMs ?? 0);
      clockSeconds = scheduledAt + stamp / 1000;
      if (at === 0) wiring.spoken(line, { id: 1, offset: 0, text: line, wordsMs: [...starts] });
      if (at === start) wiring.snapshot({ state: 'hearing', turn: 3, began: (at + 3_000) / UNIT_MS });
      const place = present ? player.position() : undefined;
      wiring.unit(at >= start && at < end ? speech : ROOM, present, true, present, 0, undefined, place, scene.late);
    }
    wiring.words({ turn: 3, text: scene.text ?? 'Stop.' });
    return effects;
  };
  const CUT = ['stop', 'interruptWork', 'stop'];

  test('“Hold on” over “I can hold it on the edge” is the person: the reply never said the phrase (r3 finding 1; base too)', async () => {
    const scene = {
      speakerDelay: 0,
      line: 'I can hold it on the edge',
      starts: [0, 200, 400, 600, 800, 1_000, 1_200],
      speech: [560, 880] as const,
      text: 'Hold on.',
    };
    expect(await play({ ...scene, late: 0 })).toEqual(CUT);
    expect(await play(scene)).toEqual(CUT);
  });

  // 3454 fix 4 (review r4, 1): adjacency is the reply's own word order, never adjacency among the moments sampled.
  test('“Hold on” over “hold [it] on” is the person even where a 128 ms capture block steps over the 80 ms “it”', async () => {
    const scene = {
      speakerDelay: 0,
      outputLatencyMs: 20,
      line: 'I can hold it on the edge',
      starts: [0, 200, 400, 560, 640, 1_000, 1_200],
      speech: [560, 880] as const,
      text: 'Hold on.',
      late: 0,
    };
    expect(await play({ ...scene, blockMs: 128 })).toEqual(CUT);
    expect(await play(scene)).toEqual(CUT);
    expect(await play({ ...scene, blockMs: 128, late: undefined })).toEqual(CUT);
  });

  test('a reply that really says “hold on” is still the reply at 128 ms capture blocks', async () => {
    const effects = await play({
      speakerDelay: 0,
      outputLatencyMs: 20,
      blockMs: 128,
      line: 'I can hold on to the edge',
      starts: [0, 200, 400, 640, 800, 1_000, 1_200],
      speech: [560, 880],
      text: 'Hold on.',
      late: 0,
    });
    expect(effects).toEqual([]);
  });

  test('“Hold on” over a reply that says “hold on” itself is the reply', async () => {
    const effects = await play({
      speakerDelay: 0,
      line: 'I can hold on to the edge',
      starts: [0, 200, 400, 600, 800, 1_000, 1_200],
      speech: [560, 880],
      text: 'Hold on.',
      late: 0,
    });
    expect(effects).toEqual([]);
  });

  test('an echo 300 ms late on an output that reports nothing (+ a 96 ms capture loop) neither cuts nor interrupts (r3 finding 2)', async () => {
    expect(await play({ speakerDelay: 300, captureDelay: 96 })).toEqual([]);
  });

  test('the same echo once the canceller has measured the path (300 ms on top of nothing reported) is the reply', async () => {
    expect(await play({ speakerDelay: 300, captureDelay: 96, late: 300 })).toEqual([]);
  });

  test('150 ms reported + 250 ms the element buffers (+ 96 ms loop): the measured 250 ms keeps the echo the reply’s', async () => {
    const scene = { outputLatencyMs: 150, speakerDelay: 400, captureDelay: 96 };
    expect(await play({ ...scene, late: 250 })).toEqual([]);
    expect(await play(scene)).toEqual([]);
  });

  // 3454 fix 4 (review r4, 2): a reported latency alone never shrinks a cold window.
  test('a cold canceller behind 150 ms reported + 250 ms the element buffers (+ 96 ms loop) neither cuts nor interrupts', async () => {
    const scene = { outputLatencyMs: 150, speakerDelay: 400, captureDelay: 96 };
    // The page's shared output reports its 150 ms; the canceller has measured nothing. What the panel hands is "not known", whatever
    // the browser reports, so the default back edge stands.
    unlockVoiceOutput({
      createContext: () =>
        ({
          currentTime: 0,
          outputLatency: 0.15,
          state: 'running',
          destination: {},
          createMediaStreamDestination: () => ({ stream: {} }),
          resume: async () => {},
          close: async () => {},
        }) as never,
      createElement: () => ({
        srcObject: undefined,
        paused: false,
        setAttribute() {},
        play: async () => {},
        pause() {},
      }),
    });
    try {
      expect(lateMs()).toBeUndefined();
      expect(await play({ ...scene, late: lateMs() })).toEqual([]);
    } finally {
      forgetVoiceOutput();
    }
    // What round 3 handed here (0: "reported, so nothing to add") cut the reply and interrupted the work.
    expect(await play({ ...scene, late: 0 })).toEqual(CUT);
  });

  test('a 300 ms latency the browser reports (+ 96 ms loop) needs nothing more', async () => {
    expect(await play({ outputLatencyMs: 300, speakerDelay: 300, captureDelay: 96, late: 0 })).toEqual([]);
  });

  test('the 96 ms loop alone, with or without a latency told', async () => {
    expect(await play({ speakerDelay: 0, captureDelay: 96, late: 0 })).toEqual([]);
    expect(await play({ speakerDelay: 0, captureDelay: 96 })).toEqual([]);
  });

  test('a person’s “Stop.” 0.6 s after the reply’s, with the delay unknown, is taken for the reply’s (the declared cost)', async () => {
    // The reply's "stop" ends at 1,360 ms; the person's starts at 1,960 ms, inside 0.2 s + UNKNOWN_LATE_MS of it.
    expect(UNKNOWN_LATE_MS).toBe(500);
    const scene = { speakerDelay: 0, speech: [1_960, 2_200] as const, text: 'Stop.' };
    expect(await play(scene)).toEqual([]);
    // With the delay measured (none beyond what is reported), it is the person.
    expect(await play({ ...scene, late: 0 })).toEqual(CUT);
  });
});

describe('every final revision over a playing reply that decides nothing says why (stop P0: a lost "Stop." left no trace)', () => {
  const reply = (line = 'once upon a time a hare raced a tortoise down the long road') => {
    const r = rig();
    r.speak(line);
    quietRoom(r);
    r.place(0);
    r.feedAll(repeat(ROOM, 25));
    r.wiring.snapshot({ state: 'hearing', turn: 3, began: r.unit() });
    r.feedAll(repeat(SPEECH, 10));
    r.feedAll(repeat(ROOM, 5));
    return r;
  };

  test('a final "Stop." over a reply that never says stop stops it, with nothing logged', () => {
    const r = reply();
    r.wiring.words({ turn: 3, text: 'Stop.', final: true });
    expect(r.effects).toContain('stop');
    expect(r.notActed).toEqual([]);
  });

  test('one real word is too few, and an interim revision logs nothing', () => {
    const r = reply();
    r.wiring.words({ turn: 3, text: 'Hare', final: false });
    expect(r.notActed).toEqual([]);
    r.wiring.words({ turn: 3, text: 'Hare', final: true });
    expect(r.effects).not.toContain('stop');
    expect(r.notActed).toEqual([{ turn: 3, why: 'too_few_words' }]);
  });

  test('the reply heard back is named: its words (echo) and its own stop word at its moment (reply_stop_word)', () => {
    const echo = reply();
    echo.wiring.words({ turn: 3, text: 'once upon a time a hare', final: true });
    expect(echo.notActed).toEqual([{ turn: 3, why: 'echo' }]);
    const own = rig();
    own.speak('one two three four five stop six', 1, [0, 400, 800, 1_200, 1_600, 2_200, 2_700]);
    quietRoom(own);
    own.place(0);
    own.feedAll(repeat(ROOM, 2_300 / UNIT_MS));
    own.wiring.snapshot({ state: 'hearing', turn: 3, began: own.unit() });
    own.feedAll(repeat(SPEECH, 10));
    own.feedAll(repeat(ROOM, 5));
    own.wiring.words({ turn: 3, text: 'Stop.', final: true });
    expect(own.effects).not.toContain('stop');
    expect(own.notActed).toEqual([{ turn: 3, why: 'reply_stop_word' }]);
  });

  test('a turn the machine never placed and words with no reply playing: the first is named, the second is an ordinary turn', () => {
    const r = rig();
    quietRoom(r);
    r.feedAll(repeat(SPEECH, 10));
    r.wiring.words({ turn: 7, text: 'please change it', final: true });
    expect(r.notActed).toEqual([{ turn: 7, why: 'not_placed' }]);
    const idle = rig();
    idle.feedAll(repeat(ROOM, 75), { armed: false });
    idle.wiring.snapshot({ state: 'hearing', turn: 1, began: idle.unit() });
    idle.feedAll(repeat(SPEECH, 10), { armed: false });
    idle.wiring.words({ turn: 1, text: 'please change it', final: true });
    expect(idle.notActed).toEqual([]);
  });
});
