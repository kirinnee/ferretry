import { describe, expect, test } from 'bun:test';
import {
  encodeSpeakFrame,
  type HeardWord,
  UNIT_SAMPLES,
  type VoiceTranscription,
  WordsAssembler,
} from '../../../contract/index.ts';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder, type Rig } from '../../support/daemon/speaker-rig.ts';

/**
 * ROUND 3 OF P1-3: THE STOP WORD IS TIED TO THE CALLER BY TIME, IN THE DAEMON. A TV (or the reply's echo) keeps one turn open over
 * the reply; the caller says "Stop." inside it, wherever in it that falls. The published verdict moves other -> me ONLY when a window
 * scored as the caller overlaps the audio where a stop word was heard (the engine's word times, else the audio the decode that first held
 * it was given); the page cuts the reply AUDIO on that move, whichever revision held the word. Another voice never cuts it, and the page
 * never stops the WORK (the daemon's judge does, once).
 *
 * The REAL `VoiceStream` (speaker rig) feeds the REAL page gate, frame by frame, as the page would read the downlink.
 */

const LONG = 'x'.repeat(900);
const TV = (text: string): readonly string[] => text.split(' ');
const TV_WORDS = TV(
  'the game is on tonight and the crowd roars louder than ever before now and then again for the last time',
);
const level = (rms: number): Int16Array => new Int16Array(UNIT_SAMPLES).fill(Math.round(rms * 32768));
const ROOM = level(0.003);
const SPEECH = level(0.1);

type Said = readonly [text: string, startMs: number];

/**
 * What the engine hears of `ms` of the turn's audio: the TV's word every 450 ms, the caller's words (`said`) where she said them
 * (the TV's word under them is gone), and only the words that have fully ended. Word times are given (native) or not (WebAssembly).
 */
const heard =
  (said: readonly Said[], timed: boolean, tv: readonly string[]) =>
  (samples: Float32Array): VoiceTranscription => {
    const ms = (samples.length / 16_000) * 1000;
    const words: HeardWord[] = [];
    tv.forEach((text, at) => {
      const startMs = at * 450;
      const covered = said.some(([, from]) => startMs < from + 500 && startMs + 300 > from);
      if (!covered) words.push({ text, startMs, lastMs: startMs, endMs: startMs + 300 });
    });
    for (const [text, startMs] of said) words.push({ text, startMs, lastMs: startMs, endMs: startMs + 400 });
    const so_far = words.filter(word => word.endMs <= ms).sort((a, b) => a.startMs - b.startMs);
    return {
      text: so_far.map(word => word.text).join(' '),
      decodeMs: 1,
      realTimeFactor: 0,
      ...(timed ? { words: so_far } : {}),
    };
  };

/** The window k of a turn (1.5 s every 0.75 s) is the caller's when it holds at least 0.4 s of where she spoke (best case for a mixed window). */
const callersWindow = (k: number, spoke: readonly Said[]): boolean =>
  spoke.some(([, from]) => Math.min(0.75 * k + 1.5, (from + 500) / 1000) - Math.max(0.75 * k, from / 1000) >= 0.4);

/** The page's half: the downlink read frame by frame, the sound of a hearing turn as speech. */
function page(r: Rig, working = false) {
  const effects: string[] = [];
  const wiring = createBargeWiring({
    pause: () => effects.push('pause'),
    resume: () => effects.push('resume'),
    stop: () => effects.push('stop'),
    interruptWork: () => effects.push('interruptWork'),
  });
  for (let at = 0; at < 75; at += 1) wiring.unit(ROOM, !working, working);
  const assembler = new WordsAssembler();
  let seen = r.snapshots().length;
  /** The unit each turn began at, on the count of the units fed here (the machine's `began`). */
  let units = 75;
  const began = new Map<number, number>();
  return {
    effects,
    pump() {
      const frames = r.snapshots();
      for (; seen < frames.length; seen += 1) {
        const snapshot = frames[seen];
        if (snapshot === undefined) continue;
        if (snapshot.state === 'hearing' && !began.has(snapshot.turn)) began.set(snapshot.turn, units);
        wiring.unit(snapshot.state === 'hearing' ? SPEECH : ROOM, !working, working);
        units += 1;
        wiring.snapshot({
          state: snapshot.state,
          turn: snapshot.turn,
          ...(began.has(snapshot.turn) ? { began: began.get(snapshot.turn) as number } : {}),
          ...(snapshot.speaker === undefined ? {} : { speaker: snapshot.speaker }),
        });
        const fragment = snapshot.words;
        const words = fragment === undefined ? undefined : assembler.accept(fragment);
        if (words !== undefined) wiring.words({ turn: words.turn, text: words.text, final: words.final });
      }
    },
  };
}

/** Locked on the caller, a long reply playing, a continuous TV turn about to open over it. */
async function world(options: {
  said: readonly Said[];
  timed: boolean;
  runtime: 'native' | 'wasm';
  working?: boolean;
  tv?: readonly string[];
}) {
  const fake = new FakeEmbedder();
  const tv = heard(options.said, options.timed, options.tv ?? TV_WORDS);
  /** The enrolment turn says a plain sentence; the TV's turn is the transcript of this test. */
  const live = { tv: false };
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    runtime: options.runtime,
    transcribe: samples => (live.tv ? tv(samples) : { text: 'please check the build', decodeMs: 1, realTimeFactor: 0 }),
  });
  r.start({ ...chat, reply: 'machine', speaker: 'on' });
  await r.talk(1_500);
  // the enrolment turn: the caller says something long (the transcript is the enrolment's own: nothing of this test's)
  fake.pick = undefined;
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
  live.tv = true;
  const base = fake.calls.length;
  fake.voice = OTHER;
  fake.pick = call => (callersWindow(call - base - 1, options.said) ? CALLER : OTHER);
  const driver = page(r, options.working === true);
  return { r, fake, driver, sent: r.sent.length };
}

/** The TV talks for `ms` over the reply, the page reading each 200 ms. */
const tvFor = async (w: Awaited<ReturnType<typeof world>>, ms: number): Promise<void> => {
  for (let at = 0; at < ms; at += 200) {
    await w.r.talk(200, true);
    w.driver.pump();
  }
};

const count = (effects: readonly string[], what: string): number => effects.filter(each => each === what).length;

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
