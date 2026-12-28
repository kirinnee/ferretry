// Realworld: loads the real Kokoro, Silero and Parakeet files (about 1 GB, public, hash-checked) and plays a reply into a microphone.
import type { ReplyThread, SpeechThread } from '../../daemon/lib/engine/ports.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  type StreamSnapshot,
  UNIT_SAMPLES,
  WordsAssembler,
  countRealWords,
  decodeDownlinkUnit,
  encodeUplinkUnit,
  hasStopWord,
} from '../../contract/index.ts';
import { createEchoCanceller } from '../../app/lib/stream/echo-canceller.ts';
import { createBargeWiring } from '../../app/lib/voice-mode/barge-wiring.ts';
import { SpeechEngine } from '../../daemon/lib/engine/engine.ts';
import { REPLY_FILES } from '../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../daemon/lib/reply/engine.ts';
import { VoiceStream } from '../../daemon/lib/stream/session.ts';
import { openRealCodec, realCodecs } from '../support/daemon/stream-codec.ts';
import { DiskFiles, nativeFor, nativeHost } from './disk-files.ts';

/**
 * THE ECHO GATE FOR TALKING OVER THE REPLY (review 3423), driven by AUDIO, never by injected words. A reply is spoken by the
 * repo's real Kokoro, played into the microphone the way junie's live harness does (every played sample copied into the mic at
 * +30 ms, gain 0.3 for a narrow screen and 0.6 for a wide one, the browser's own echo cancellation bypassed: the worst case), and
 * from there everything is the product's: the page's canceller (`createEchoCanceller`, fed the played sound as its reference and cut
 * into 40 ms units as `mic-source.ts` does), the cold link class's Opus, the daemon's `VoiceStream` with the real Silero and Parakeet,
 * and the page's `createBargeWiring` fed the stream's own snapshots and words. The player obeys the wiring: a pause holds it, a
 * resume goes on, a stop ends the reply.
 *
 * COLD ONSET: each run starts from idle, a fresh canceller and a fresh stream, and the reply's first word is "Welcome!" alone, then
 * a pause, so the recogniser hears the reply's own first word before the canceller has found the delay. The ferret is working the
 * whole time, so a self-interrupt shows up both as a reply `stop` and as a work Esc (`interruptWork`).
 *
 * BEYOND BASE, exactly: every stop and Esc is noted with the words that made it. The bar is base's (two real words stop the reply,
 * three Esc the work, one stop word either), so a stop on fewer than two real words, or an Esc on fewer than three, with no stop
 * word, is one base would not have made on those words: a self-interrupt beyond base.
 *   - echo only: 0 stops and 0 Escs beyond base (a garbled echo base also acts on is printed, never hidden);
 *   - the person over the reply (Kokoro, gain 0.5, or `FY_VOICE_BARGE_PERSON_GAIN`): one stop word ("Stop." and "Wait." at 5.5 s,
 *     and early, "Stop." at 1 s and "Wait." at 2.5 s), and words of their own at base's bar ("Mario, use staging." at 5.5 s, none of
 *     them a reply word): one Esc at most, and no echo beyond base. Whether their words were heard and how soon they stopped the
 *     reply and Esc'd the work (`stopS`, `escS`, seconds from their first sound) are printed to compare with base.
 *
 * It runs only when asked, `FY_VOICE_BARGE_REAL=1` (like every model-backed voice test). FY_VOICE_ENGINE_DIR and FY_REPLY_VOICE_DIR
 * name the folders the engine files are kept in. It runs in real time, about 20 s a run (ten runs; `FY_VOICE_BARGE_RUNS` repeats
 * each). A run's outcome varies more between processes than within one, so compare several processes.
 */
const ASKED = process.env.FY_VOICE_BARGE_REAL === '1';
const RATE = 16_000;
/** The cold link class: the one a page opens in. */
const LINK = 'a';
/** A ScriptProcessor block (`mic-source.ts` opens one of 2,048). */
const BLOCK = 2_048;
const DELAY = Math.round(0.03 * RATE);
const LEAD_S = 1.5;
const TAIL_S = 4;
const GAP_S = 0.35;
/** The reply, line by line: its first word alone, then the rest. */
const REPLY = [
  'Welcome!',
  'I looked at the login redirect and found the bug.',
  'The session cookie was written after the redirect, so the page never saw it.',
  'I moved the write before the redirect, and the tests pass now.',
];
/** More replies of the same shape (first word alone, then three lines of four to fourteen words), for a speed measured on different
 * sentences instead of repeats of one: `FY_VOICE_BARGE_SETS=n` (default 1: only the reply above) plays the first n of REPLY plus these. */
const MORE_REPLIES = [
  [
    'Welcome!',
    'I read the build log and the failure is a missing import.',
    'The file moved last week, and two other files still point at the old place.',
    'I fixed all three paths and the build passes on my side.',
  ],
  [
    'Welcome!',
    'The migration ran cleanly and added the new column.',
    'Every old row keeps its value, and the new column starts empty.',
    'Nothing needs to be done by you before the next release.',
  ],
  [
    'Welcome!',
    'I checked the memory use of the worker over ten minutes.',
    'It grows slowly while the queue is full and drops when the queue empties.',
    'That looks normal to me, so I did not change anything.',
  ],
  [
    'Welcome!',
    'Your question has two parts, and the first part is easy.',
    'The setting lives in the config file, one line near the top.',
    'The second part needs a decision from you, so I stopped there.',
  ],
  [
    'Welcome!',
    'The tests that failed all use the same helper.',
    'The helper builds a date from the local clock, which is why they fail at night.',
    'I gave it a fixed time, and now they pass at any hour.',
  ],
  [
    'Welcome!',
    'I compared the two versions of the page side by side.',
    'The only real difference is the spacing under the heading and one colour.',
    'I kept the newer spacing and put the older colour back.',
  ],
  [
    'Welcome!',
    'The server answered slowly because the cache was cold.',
    'After the first request the answers came back in a fraction of a second.',
    'I added a warm-up step so the first visitor is not the slow one.',
  ],
] as const;
const SET_COUNT = Math.max(1, Math.min(1 + MORE_REPLIES.length, Number(process.env.FY_VOICE_BARGE_SETS ?? '1')));
/** The replies in play: set 0 is the reply above; `FY_VOICE_BARGE_SETS` adds more. */
const REPLIES: readonly (readonly string[])[] = [REPLY, ...MORE_REPLIES].slice(0, SET_COUNT);
/** What the person says over the reply, and how many seconds after its first sound: a stop word (also cutting in early, 1 s: before
 * the canceller has found the delay; 2.5 s: just after), and words of their own, none of them a reply word, at base's bar. */
const PEOPLE = [
  { text: 'Mario, use staging.', atS: 5.5, heard: /mario|staging/iu },
  { text: 'Stop.', atS: 5.5, heard: /stop/iu },
  { text: 'Wait.', atS: 5.5, heard: /wait/iu },
  { text: 'Stop.', atS: 1, heard: /stop/iu },
  { text: 'Wait.', atS: 2.5, heard: /wait/iu },
] as const;
/** The person's voice into the microphone (`FY_VOICE_BARGE_PERSON_GAIN`, default 0.5; 0.25 is about 6 dB quieter). */
const PERSON_GAIN = Number(process.env.FY_VOICE_BARGE_PERSON_GAIN ?? '0.5');
type Person = (typeof PEOPLE)[number];
/** How many times each case runs (`FY_VOICE_BARGE_RUNS`, default 1): a run's outcome varies with real-time scheduling. */
const RUNS = Math.max(1, Number(process.env.FY_VOICE_BARGE_RUNS ?? '1'));
/** The speed of the reply's voice (`replyVoice.speed`; `FY_REPLY_SPEED`, default 1.0). The person's own lines are always made at 1.0. */
const REPLY_SPEED = Number(process.env.FY_REPLY_SPEED ?? '1');
const repeat = <T>(cases: readonly T[]): T[] => cases.flatMap(each => Array.from({ length: RUNS }, () => each));

const realClock = {
  nowMs: () => performance.now(),
  every: (interval: number, fn: () => void) => {
    const timer = setInterval(fn, interval);
    return () => clearInterval(timer);
  },
  after: (delay: number, fn: () => void) => {
    const timer = setTimeout(fn, delay);
    return () => clearTimeout(timer);
  },
};

const nonce = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('');

const toUnit = (samples: Float32Array, at: number): Int16Array => {
  const unit = new Int16Array(UNIT_SAMPLES);
  for (let index = 0; index < UNIT_SAMPLES; index += 1)
    unit[index] = Math.max(-32768, Math.min(32767, Math.round((samples[at + index] ?? 0) * 32768)));
  return unit;
};

const join = (parts: readonly Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

interface Run {
  readonly stops: number;
  readonly escs: number;
  readonly pauses: number;
  /** Stops and Escs the old word counts would not have made on the words that made them. */
  readonly beyondBase: readonly string[];
  /** The words that made each Esc. */
  readonly escWords: readonly string[];
  readonly words: readonly string[];
  readonly sent: readonly string[];
  /** Stops and Escs made by words that are not the person's: the reply interrupting itself. */
  readonly selfStops: number;
  readonly selfEscs: number;
  /** Seconds from the person's first sound to the first stop / Esc made by their word (undefined: none). */
  readonly stopS: number | undefined;
  readonly escS: number | undefined;
}

describe.skipIf(!ASKED)('the reply heard back through the real canceller and the real recogniser', () => {
  let speech: SpeechEngine;
  let reply: ReplyVoiceEngine;
  let speed = REPLY_SPEED;
  /** Each line's samples, 16 kHz. */
  let lines: Float32Array[][] = [];
  const voices = new Map<string, Float32Array>();

  beforeAll(async () => {
    const log = { info: () => undefined, warn: () => undefined };
    speech = new SpeechEngine({
      http: { request: async url => await fetch(url, { redirect: 'manual' }) },
      files: new DiskFiles(process.env.FY_VOICE_ENGINE_DIR ?? '/tmp/claude-1000/vc-native-bench/real/speech'),
      native: nativeFor(process.env.FY_STT_ENGINE),
      clock: { after: (delay, fn) => realClock.after(delay as number, fn) },
      machine: () => 'this box',
      start: () => nativeHost('speech') as SpeechThread,
      log,
    });
    reply = new ReplyVoiceEngine({
      native: nativeFor(process.env.FY_REPLY_ENGINE),
      http: { request: async (url, init) => await fetch(url, init) },
      files: new DiskFiles(process.env.FY_REPLY_VOICE_DIR ?? '/tmp/claude-1000/vc-native-bench/real/reply'),
      clock: { after: () => () => undefined },
      machine: () => 'this box',
      start: () => nativeHost('reply') as ReplyThread,
      speed: () => speed,
      log,
      catalog: REPLY_FILES,
    });
    for (const engine of [speech, reply]) {
      await engine.install();
      await engine.settled();
      expect((await engine.view()).state).toBe('ready');
    }
    lines = [];
    speed = REPLY_SPEED;
    for (const text of REPLIES) {
      const made: Float32Array[] = [];
      for (const line of text) made.push((await reply.speak(line)).samples);
      lines.push(made);
    }
    speed = 1;
    for (const each of PEOPLE)
      if (!voices.has(each.text)) voices.set(each.text, (await reply.speak(each.text)).samples);
    await reply.unload();
  }, 900_000);

  afterAll(async () => {
    await speech.unload();
  });

  async function play(gain: number, person?: Person, set = 0): Promise<Run> {
    const text = REPLIES[set] as readonly string[];
    const effects: string[] = [];
    let sentUnits = 0;
    const sent: string[] = [];
    const beyondBase: string[] = [];
    const escWords: string[] = [];
    const words: string[] = [];
    let selfStops = 0;
    let selfEscs = 0;
    let stopS: number | undefined;
    let escS: number | undefined;
    const personFrom = person === undefined ? undefined : Math.round((LEAD_S + person.atS) * RATE);
    // THE PLAYER: the reply's lines with a gap between them, held by a pause, ended by a stop.
    const gap = new Float32Array(Math.round(GAP_S * RATE));
    const starts: number[] = [];
    const parts: Float32Array[] = [];
    let length = 0;
    for (const line of lines[set] as Float32Array[]) {
      starts.push(length);
      parts.push(line, gap);
      length += line.length + gap.length;
    }
    const audio = join(parts);
    let position = 0;
    let paused = false;
    let stopped = false;
    let started = false;
    let nextLine = 0;
    const armed = (): boolean => started && !stopped && position < audio.length;

    const wiring = createBargeWiring({
      pause: () => {
        effects.push('pause');
        paused = true;
      },
      resume: () => {
        effects.push('resume');
        paused = false;
      },
      stop: () => {
        effects.push('stop');
        stopped = true;
      },
      retire: () => undefined,
      interruptWork: () => effects.push('interruptWork'),
    });

    // THE MACHINE: the real stream and engine; the ferret is a recorder.
    const assembler = new WordsAssembler();
    let echo: string | undefined;
    const downstream: SocketDownstream = {
      send: frame => {
        const snapshot: StreamSnapshot = decodeDownlinkUnit(LINK, frame as Uint8Array).snapshot;
        echo = snapshot.nonce;
        wiring.snapshot(snapshot);
        if (snapshot.words !== undefined) {
          const whole = assembler.accept(snapshot.words);
          if (whole !== undefined) {
            words.push(`${whole.turn}:${whole.text}${whole.final ? ' (final)' : ''}`);
            const before = effects.length;
            wiring.words({ turn: whole.turn, text: whole.text });
            const made = effects.slice(before);
            const real = hasStopWord(whole.text) ? Number.POSITIVE_INFINITY : countRealWords(whole.text);
            if (made.includes('interruptWork')) escWords.push(whole.text);
            const theirs = person?.heard.test(whole.text) === true;
            const at = personFrom === undefined ? 0 : (sentUnits * UNIT_SAMPLES - personFrom) / RATE;
            if (made.includes('stop')) {
              if (!theirs) selfStops += 1;
              else stopS ??= at;
            }
            if (made.includes('interruptWork')) {
              if (!theirs) selfEscs += 1;
              else escS ??= at;
            }
            if (made.includes('stop') && real < 2) beyondBase.push(`stop on ${JSON.stringify(whole.text)}`);
            if (made.includes('interruptWork') && real < 3) beyondBase.push(`Esc on ${JSON.stringify(whole.text)}`);
          }
        }
        return (frame as Uint8Array).byteLength;
      },
      close: () => undefined,
      bufferedBytes: () => 0,
    };
    const stream = new VoiceStream({
      engine: speech,
      clock: realClock as never,
      codecs: realCodecs(),
      downstream,
      streamId: 'barge',
      nonce,
      send: async (_ferret, message) => {
        sent.push(message);
        return { ok: true };
      },
      mayChat: () => true,
      resolveFerret: async reference => reference,
      recordSent: () => undefined,
      claimFerret: () => () => undefined,
      onEnd: () => undefined,
      log: { info: () => undefined },
    });
    await stream.open();
    stream.fromClient(
      JSON.stringify({
        t: 'start',
        v: 2,
        codec: 'opus',
        class: LINK,
        purpose: 'chat',
        ferretId: 'barge-ferret',
        session: 'barge-session',
        timeline: 1,
      }),
    );

    // THE ROOM: the played sound reaches the microphone 30 ms later at `gain`, over a faint noise floor; the person's word goes
    // straight into the microphone (the canceller has no reference for it).
    const canceller = createEchoCanceller();
    const phone = openRealCodec(LINK);
    const total = Math.ceil(((LEAD_S + TAIL_S) * RATE + audio.length) / BLOCK) * BLOCK;
    const played = new Float32Array(total);
    const voice = new Float32Array(total);
    let seed = 7;
    const noise = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return (seed / 2 ** 31) * 2 - 1;
    };
    let queue = new Float32Array(0);
    let rawQueue = new Float32Array(0);
    let queueEcho = 0;
    if (person !== undefined && personFrom !== undefined)
      voice.set(voices.get(person.text) as Float32Array, personFrom);
    const begun = performance.now();
    for (let from = 0; from < total; from += BLOCK) {
      // What the player plays in this block (the state as the block begins: a pause or a stop lands on the next block).
      const heardAtCapture = armed() && (position > 0 || paused);
      for (let index = from; index < from + BLOCK; index += 1) {
        if (!started && index >= LEAD_S * RATE) {
          started = true;
          wiring.replyStarted();
        }
        if (!armed() || paused) continue;
        if (nextLine < starts.length && position >= (starts[nextLine] as number)) {
          wiring.spoken(text[nextLine] as string);
          nextLine += 1;
        }
        played[index] = audio[position] as number;
        position += 1;
      }
      const mic = new Float32Array(BLOCK);
      for (let index = 0; index < BLOCK; index += 1) {
        const at = from + index;
        mic[index] = gain * (played[at - DELAY] ?? 0) + PERSON_GAIN * (voice[at] as number) + 0.0015 * noise();
      }
      const cancelled = canceller.process(mic, played.subarray(from, from + BLOCK));
      // Cut into 40 ms units exactly as `mic-source.ts` does: the echo of the block carried, `raw` only where the canceller changed it.
      const joined = join([queue, cancelled.out]);
      const rawJoined = join([rawQueue, mic]);
      let at = 0;
      let carried = queueEcho;
      for (; at + UNIT_SAMPLES <= joined.length; at += UNIT_SAMPLES) {
        const samples = toUnit(joined, at);
        const rawUnit = at + UNIT_SAMPLES <= rawJoined.length ? toUnit(rawJoined, at) : undefined;
        const changed = rawUnit?.some((sample, index) => sample !== samples[index]) === true;
        stream.fromClient(
          encodeUplinkUnit(LINK, { packet: phone.encode(samples), control: 'none', echo, heard: heardAtCapture }),
        );
        wiring.unit(
          samples,
          armed(),
          true,
          heardAtCapture,
          Math.max(carried, cancelled.echo),
          changed ? rawUnit : undefined,
        );
        carried = 0;
        sentUnits += 1;
        const due = begun + ((sentUnits * UNIT_SAMPLES) / RATE) * 1000;
        await Bun.sleep(Math.max(0, due - performance.now()));
      }
      queueEcho = at < joined.length ? Math.max(carried, cancelled.echo) : 0;
      queue = joined.slice(at);
      rawQueue = rawJoined.slice(at);
    }
    await Bun.sleep(1_500);
    stream.close();
    const run = {
      stops: effects.filter(effect => effect === 'stop').length,
      escs: effects.filter(effect => effect === 'interruptWork').length,
      pauses: effects.filter(effect => effect === 'pause').length,
      beyondBase,
      escWords,
      words,
      sent,
      selfStops,
      selfEscs,
      stopS,
      escS,
    };
    console.log(
      `gain ${gain}, reply ${set}${person === undefined ? '' : ` + "${person.text}" at ${person.atS} s`}: stops ${run.stops}, Escs ${run.escs}, pauses ${run.pauses}`,
      JSON.stringify({
        selfStops,
        selfEscs,
        stopS,
        escS,
        effects,
        beyondBase,
        escWords,
        words,
        sent,
        erleDb: canceller.stats().erleDb,
        delayMs: canceller.stats().delayMs,
      }),
    );
    return run;
  }

  test.each(repeat([0.3, 0.6].flatMap(gain => REPLIES.map((_, set) => ({ gain, set })))))(
    'cold onset, the reply alone (+30 ms, gain $gain, reply $set): its own words never stop it or Esc the work beyond the old rule',
    async ({ gain, set }) => {
      const run = await play(gain, undefined, set);
      expect(run.beyondBase).toEqual([]);
    },
    300_000,
  );

  test.each(repeat([0.3, 0.6].flatMap(gain => PEOPLE.map(person => ({ gain, person })))))(
    'cold onset, the person over the reply (gain $gain, $person.text at $person.atS s): one Esc at most, no echo beyond base',
    async ({ gain, person }) => {
      const run = await play(gain, person);
      // Whether the recogniser wrote the person's word down at all, and how soon it acted (`stopS`, `escS`), are printed, never
      // asserted: base misses them as often (a misheard "Stop.", an early "Mario." under the reply), and the latency is base vs this
      // change in the PR. What this change could make worse is asserted: one Esc at most, and no echo acting beyond the old rule.
      expect(run.escs).toBeLessThanOrEqual(1);
      expect(run.beyondBase.filter(made => !person.heard.test(made))).toEqual([]);
    },
    300_000,
  );
});
