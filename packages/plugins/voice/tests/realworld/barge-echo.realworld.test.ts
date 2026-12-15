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
 * THE ECHO GATE FOR "ONE REAL WORD INTERRUPTS" (review 3423 r1), driven by AUDIO, never by injected words. A reply is spoken by the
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
 * BEYOND BASE, exactly: every stop and Esc is noted with the words that made it. Everything that decides one (the exact echo check,
 * where the turn began, the turn working) is the code before one real word; only the number of words changed (two real words
 * stopped the reply, three Escs the work, a stop word either). So a stop on fewer than two real words, or an Esc on fewer than
 * three, with no stop word, is one the old rule would not have made on those words: a self-interrupt this change added.
 *   - echo only: 0 stops and 0 Escs beyond base (a garbled echo the old rule also acted on is printed, never hidden);
 *   - one real word ("Mario.", Kokoro, gain 0.5, said over the reply and NOT one of its words) mixed in: exactly one Esc, and the
 *     reply is stopped.
 *
 * It runs only when asked, `FY_VOICE_BARGE_REAL=1` (like every model-backed voice test). FY_VOICE_ENGINE_DIR and FY_REPLY_VOICE_DIR
 * name the folders the engine files are kept in. It runs in real time: about two minutes for the four runs.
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
const PERSON = 'Mario.';
/** Seconds after the reply's first sound when the person says their word. */
const PERSON_AT_S = 5.5;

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
}

describe.skipIf(!ASKED)('the reply heard back through the real canceller and the real recogniser', () => {
  let speech: SpeechEngine;
  let reply: ReplyVoiceEngine;
  /** Each line's samples, 16 kHz. */
  let lines: Float32Array[] = [];
  let person: Float32Array = new Float32Array(0);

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
      log,
      catalog: REPLY_FILES,
    });
    for (const engine of [speech, reply]) {
      await engine.install();
      await engine.settled();
      expect((await engine.view()).state).toBe('ready');
    }
    lines = [];
    for (const line of REPLY) lines.push((await reply.speak(line)).samples);
    person = (await reply.speak(PERSON)).samples;
    await reply.unload();
  }, 900_000);

  afterAll(async () => {
    await speech.unload();
  });

  async function play(gain: number, withPerson: boolean): Promise<Run> {
    const effects: string[] = [];
    const sent: string[] = [];
    const beyondBase: string[] = [];
    const escWords: string[] = [];
    const words: string[] = [];
    // THE PLAYER: the reply's lines with a gap between them, held by a pause, ended by a stop.
    const gap = new Float32Array(Math.round(GAP_S * RATE));
    const starts: number[] = [];
    const parts: Float32Array[] = [];
    let length = 0;
    for (const line of lines) {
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
    if (withPerson) voice.set(person, Math.round((LEAD_S + PERSON_AT_S) * RATE));
    const begun = performance.now();
    let sentUnits = 0;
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
          wiring.spoken(REPLY[nextLine] as string);
          nextLine += 1;
        }
        played[index] = audio[position] as number;
        position += 1;
      }
      const mic = new Float32Array(BLOCK);
      for (let index = 0; index < BLOCK; index += 1) {
        const at = from + index;
        mic[index] = gain * (played[at - DELAY] ?? 0) + 0.5 * (voice[at] as number) + 0.0015 * noise();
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
    };
    console.log(
      `gain ${gain}${withPerson ? ` + "${PERSON}"` : ''}: stops ${run.stops}, Escs ${run.escs}, pauses ${run.pauses}`,
      JSON.stringify({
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

  test.each([0.3, 0.6])(
    'cold onset, the reply alone (+30 ms, gain %p): its own words never stop it or Esc the work beyond the old rule',
    async gain => {
      const run = await play(gain, false);
      expect(run.beyondBase).toEqual([]);
    },
    300_000,
  );

  test.each([0.3, 0.6])(
    'cold onset, one real word of the person over the reply (gain %p): one Esc, never two, and the reply stops',
    async gain => {
      const run = await play(gain, true);
      expect(run.words.some(line => /mario/iu.test(line))).toBe(true);
      expect(run.escs).toBe(1);
      expect(run.stops).toBeGreaterThanOrEqual(1);
      // The work is interrupted once per working turn. When an echo the old rule ALSO acts on (several misheard words) came first,
      // it took that Esc (printed above, the declared gap); otherwise it is the person's one word that takes it.
      expect(run.escWords.every(text => /mario/iu.test(text) || countRealWords(text) >= 3)).toBe(true);
    },
    300_000,
  );
});
