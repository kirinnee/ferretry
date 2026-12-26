import { expect } from 'bun:test';
import {
  encodeSpeakFrame,
  type HeardWord,
  UNIT_SAMPLES,
  type VoiceTranscription,
  WordsAssembler,
} from '../../../contract/index.ts';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';
import { CALLER, OTHER, chat, rig, spoken, turn, FakeEmbedder, type Rig } from './speaker-rig.ts';

/**
 * A CONTINUOUS TV TURN OVER THE REPLY, with the caller's words said inside it: the REAL `VoiceStream` (speaker rig) feeding the REAL
 * page gate, frame by frame, as the page would read the downlink. Shared by the stop-tie sweep (the reply AUDIO) and the stop-work
 * tests (the WORK).
 */

const LONG = 'x'.repeat(900);
export const TV = (text: string): readonly string[] => text.split(' ');
const TV_WORDS = TV(
  'the game is on tonight and the crowd roars louder than ever before now and then again for the last time',
);
const level = (rms: number): Int16Array => new Int16Array(UNIT_SAMPLES).fill(Math.round(rms * 32768));
const ROOM = level(0.003);
const SPEECH = level(0.1);

export type Said = readonly [text: string, startMs: number];

/**
 * What the engine hears of `ms` of the turn's audio: the TV's word every 450 ms, the caller's words (`said`) where she said them
 * (the TV's word under them is gone), and only the words that have fully ended. Word times are given (native) or not (WebAssembly).
 */
const heard =
  (said: readonly Said[], timed: boolean, tv: readonly Said[]) =>
  (samples: Float32Array): VoiceTranscription => {
    const ms = (samples.length / 16_000) * 1000;
    const words: HeardWord[] = [];
    for (const [text, startMs] of tv) {
      const covered = said.some(([, from]) => startMs < from + 500 && startMs + 300 > from);
      if (!covered) words.push({ text, startMs, lastMs: startMs, endMs: startMs + 300 });
    }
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
export function page(
  r: Rig,
  working = false,
  hooks: { readonly interrupt?: (turn: number) => void; readonly stop?: (turn?: number) => void } = {},
) {
  const effects: string[] = [];
  const wiring = createBargeWiring({
    pause: () => effects.push('pause'),
    resume: () => effects.push('resume'),
    stop: turn => {
      effects.push('stop');
      hooks.stop?.(turn);
    },
    retire: () => undefined,
    interruptWork: turn => {
      effects.push('interruptWork');
      hooks.interrupt?.(turn);
    },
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
export async function world(options: {
  said: readonly Said[];
  timed: boolean;
  runtime: 'native' | 'wasm';
  working?: boolean;
  /** No reply is playing when the TV's turn opens (the ferret is idle, or its work runs silently). */
  idle?: boolean;
  tv?: readonly string[];
  /** The TV's words with their own times (ms into the turn): replaces `tv`, one word every 450 ms. */
  tvAt?: readonly Said[];
}) {
  const fake = new FakeEmbedder();
  const tv = heard(
    options.said,
    options.timed,
    options.tvAt ?? (options.tv ?? TV_WORDS).map((text, at): Said => [text, at * 450]),
  );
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
  if (options.idle !== true) r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LONG }));
  await r.talk(1_000);
  live.tv = true;
  const base = fake.calls.length;
  fake.voice = OTHER;
  fake.pick = call => (callersWindow(call - base - 1, options.said) ? CALLER : OTHER);
  const driver = page(r, options.working === true);
  return { r, fake, driver, sent: r.sent.length };
}

/** The TV talks for `ms` over the reply, the page reading each 200 ms. */
export const tvFor = async (w: Awaited<ReturnType<typeof world>>, ms: number): Promise<void> => {
  for (let at = 0; at < ms; at += 200) {
    await w.r.talk(200, true);
    w.driver.pump();
  }
};

export const count = (effects: readonly string[], what: string): number => effects.filter(each => each === what).length;
