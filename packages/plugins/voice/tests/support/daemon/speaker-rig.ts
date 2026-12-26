import { fixedClock } from '@ferretry/kernel/testing';
import { decodedOnce } from './decoded.ts';
import type { SocketDownstream } from '@ferretry/kernel/contract';
import {
  type SpeakerAvailability,
  type SpeakerEmbedder,
  type StreamSnapshot,
  type VoiceSpan,
  type VoiceTranscription,
  decodeDownlinkUnit,
} from '../../../contract/index.ts';
import { spansFromProbabilities, VAD_CHUNK } from '../../../daemon/lib/engine/spans.ts';
import type { SendOptions } from '../../../daemon/lib/stream/send-now.ts';
import { StreamRegistry } from '../../../daemon/lib/stream/registry.ts';
import { VoiceStream, type StreamParts } from '../../../daemon/lib/stream/session.ts';
import { fakeCodecs, uplink } from './stream-codec.ts';
import { turnsOver } from './turns.ts';
import { nextTurn } from '../turns.ts';

/**
 * SPEAKER LOCK on a stream: the real `VoiceStream` over a FAKE embedder. Every voice reaches the stream as the same fake
 * loud sound, so which voice is speaking is whatever the fake embedder is told to answer: `speaker.voice` is set before each turn.
 */

const snapshotOf = (frame: Uint8Array): StreamSnapshot => decodeDownlinkUnit('clean', frame).snapshot;
const LOUD = 6_000;

const fakeSpans = (samples: Float32Array, floor = LOUD): readonly VoiceSpan[] => {
  const probabilities: number[] = [];
  for (let at = 0; at + VAD_CHUNK <= samples.length; at += VAD_CHUNK) {
    let peak = 0;
    for (let index = at; index < at + VAD_CHUNK; index += 1) peak = Math.max(peak, Math.abs(samples[index] ?? 0));
    probabilities.push(peak * 32768 >= floor ? 0.9 : 0.05);
  }
  return spansFromProbabilities(probabilities, samples.length);
};

const unit = (degrees: number): Float32Array =>
  Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);
/** The caller, and two other voices. */
export const CALLER = unit(0);
export const OTHER = unit(90);
export const THIRD = unit(180);
/** Not the caller, not clearly another voice either: cosine 0.34 to the caller. */
export const NEAR = unit(70);

export class FakeEmbedder implements SpeakerEmbedder {
  voice: Float32Array = CALLER;
  availability: SpeakerAvailability = { ok: true };
  /** The voice of an embed longer than one window (stage 2's stretch), when it is not `voice`: a lookalike passes window by window. */
  stretchVoice: Float32Array | undefined;
  /** Every embed: how many seconds it was given. */
  readonly calls: number[] = [];
  /** Called as each embed begins. */
  onEmbed: () => void = () => undefined;
  delayMs = 0;
  /** Which voice an embed hears, by its number (counted in `calls`, this one included); `undefined` keeps `voice`. */
  pick: ((call: number) => Float32Array | undefined) | undefined;
  fail = false;
  /** Embeds from this call number on (counted in `calls`) never come back: a stuck model, so the budget of the end of a turn runs out. */
  hangFrom: number | undefined;
  /** An embed longer than one window (stage 2's stretch) throws; the windows embed as usual. */
  failStretch = false;
  async available(): Promise<SpeakerAvailability> {
    return this.availability;
  }
  async embed(samples: Float32Array): Promise<Float32Array> {
    this.calls.push(samples.length / 16_000);
    this.onEmbed();
    if (this.hangFrom !== undefined && this.calls.length >= this.hangFrom)
      return new Promise<Float32Array>(() => undefined);
    if (this.delayMs > 0) await new Promise(resolve => setTimeout(resolve, this.delayMs));
    if (this.fail) throw new Error('embedder broke');
    if (this.failStretch && samples.length > 24_000) throw new Error('stretch broke');
    // A window is 1.5 s (24 000 samples) at the longest; anything longer is stage 2's stretch.
    if (samples.length > 24_000 && this.stretchVoice !== undefined) return this.stretchVoice;
    return this.pick?.(this.calls.length) ?? this.voice;
  }
}

const settle = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await nextTurn();
};

type Logged = { message: string; fields?: Record<string, string | number | boolean> | undefined; at: number };

export async function rig(
  options: {
    speaker?: SpeakerEmbedder | undefined;
    /** The words a voice is heard as (the engine decodes as the turn goes, so the words follow the voice, not a count). */
    words?: (voice: Float32Array) => string;
    /** The words the engine heard WITH their times (ms from the turn's start): the text is then these words. */
    timed?: readonly [text: string, startMs: number][];
    /** The whole take decoded from the samples it is given (their length says how far the turn has gone); replaces `words` and `timed`. */
    transcribe?: (samples: Float32Array) => VoiceTranscription;
    /** The sample level from which the fake voice detector calls a chunk speech (default 6 000; lower it to talk softly). */
    speechFloor?: number;
    /** Which engine decodes: `native` keeps interim words the whole turn (default WebAssembly: 5 s). */
    runtime?: 'native' | 'wasm';
    reply?: StreamParts['reply'];
    /** The keyword spotter of a playing reply. */
    spotter?: StreamParts['spotter'];
    decode?: () => Promise<void>;
    /** The switch "Send short words too" and what the ferret is doing (default: none, so every turn is sent). */
    shortWords?: StreamParts['shortWords'];
    /** Where words that could not go are kept (default: nowhere). */
    kept?: StreamParts['kept'];
    /** What the ferret's mailbox answers (default: accepted); every attempt is recorded in `sentIds` first. */
    send?: (
      message: string,
      sendId: string,
      sendOptions?: SendOptions,
    ) => Promise<{ ok: true } | { ok: false; code: string }>;
    mayChat?: () => boolean;
    /** The speaker print kept across reopens of one voice-mode session (`speaker/keep.ts`): a suite shares one between rigs. */
    prints?: StreamParts['prints'];
  } = {},
) {
  const clock = fixedClock();
  const frames: Uint8Array[] = [];
  const closes: { code: number; reason: string }[] = [];
  const sent: string[] = [];
  /** The send id of each message in `sent`, and a switch that makes the next sends fail. */
  const sendIds: string[] = [];
  const control = { refuseSend: false, chatGranted: true };
  /** The send id of every attempt, in order (a refused one included). */
  const sentIds: string[] = [];
  const logs: Logged[] = [];
  let counter = 0;
  const registry = new StreamRegistry();
  const downstream: SocketDownstream = {
    send(frame) {
      frames.push(frame as Uint8Array);
      return (frame as Uint8Array).byteLength;
    },
    close(code, reason) {
      closes.push({ code, reason });
    },
    bufferedBytes: () => 0,
  };
  const stream = new VoiceStream({
    codecs: fakeCodecs(),
    engine: {
      detectSpeech: async samples => fakeSpans(samples, options.speechFloor),
      openTurn: turnsOver(
        async samples => {
          await options.decode?.();
          if (options.transcribe !== undefined) return options.transcribe(samples);
          const text =
            options.words?.((options.speaker as FakeEmbedder | undefined)?.voice ?? CALLER) ?? 'please check the build';
          if (options.timed === undefined) return { text, decodeMs: 1, realTimeFactor: 0 };
          const words = options.timed.map(([word, startMs]) => ({
            text: word,
            startMs,
            lastMs: startMs,
            endMs: startMs + 300,
          }));
          return { text: words.map(word => word.text).join(' '), decodeMs: 1, realTimeFactor: 0, words };
        },
        undefined,
        options.runtime,
      ),
    },
    ...(options.reply === undefined ? {} : { reply: options.reply }),
    ...(options.spotter === undefined ? {} : { spotter: options.spotter }),
    ...('speaker' in options && options.speaker !== undefined ? { speaker: options.speaker } : {}),
    ...(options.prints === undefined ? {} : { prints: options.prints }),
    ...(options.shortWords === undefined ? {} : { shortWords: options.shortWords }),
    ...(options.kept === undefined ? {} : { kept: options.kept }),
    clock,
    downstream,
    streamId: 'spk123',
    nonce: () => `${(counter++).toString(16).padStart(16, '0')}`.replace(/^0{16}$/u, '0000000000000001'),
    send: async (_ferretId, message, sendId, sendOptions) => {
      sentIds.push(sendId);
      if (control.refuseSend) return { ok: false, code: 'send_failed' };
      const answer = (await options.send?.(message, sendId, sendOptions)) ?? { ok: true as const };
      if (answer.ok) {
        sent.push(message);
        sendIds.push(sendId);
      }
      return answer;
    },
    mayChat: () => control.chatGranted && (options.mayChat?.() ?? true),
    resolveFerret: async reference => reference,
    recordSent: () => undefined,
    claimFerret: ferret => registry.claimFerret(ferret),
    onEnd: () => undefined,
    log: { info: (message, fields) => void logs.push({ message, fields, at: performance.now() }) },
  });
  await stream.open();
  let echo: string | undefined;
  const snapshotsOf = decodedOnce(frames, snapshotOf);
  const snapshots = (): StreamSnapshot[] => [...snapshotsOf()];
  return {
    clock,
    sent,
    sendIds,
    control,
    sentIds,
    logs,
    closes,
    stream,
    snapshots,
    snapshot: () => snapshots().at(-1) as StreamSnapshot,
    start: (record: object) => stream.fromClient(JSON.stringify(record)),
    async talk(
      ms: number,
      loud: boolean | 'strong' | { readonly level: number } = false,
      heard = false,
    ): Promise<void> {
      for (let at = 0; at < ms; at += 40) {
        await clock.advance(40);
        const latest = frames.at(-1);
        if (latest !== undefined) echo = snapshotOf(latest).nonce;
        stream.fromClient(
          uplink('clean', typeof loud === 'object' ? { level: loud.level, echo, heard } : { loud, echo, heard }),
        );
        if (at % 200 === 160) await settle();
      }
      await settle();
    },
  };
}
export type Rig = Awaited<ReturnType<typeof rig>>;

export const chat = {
  t: 'start',
  v: 2,
  codec: 'opus',
  class: 'clean',
  purpose: 'chat',
  ferretId: 'fer-1',
  session: 'vm-test-session',
  speaker: 'on',
} as const;

/** One turn: `voice` talks for `ms`, then the pause that ends the turn. */
export async function turn(
  r: Rig,
  fake: FakeEmbedder,
  voice: Float32Array,
  ms = 4_000,
  level: boolean | 'strong' | { readonly level: number } = true,
): Promise<void> {
  fake.voice = voice;
  await r.talk(ms, level);
  await r.talk(1_500);
}

export const spoken = (): { reply: NonNullable<StreamParts['reply']>; lines: string[] } => {
  const lines: string[] = [];
  return {
    lines,
    reply: {
      view: async () => ({ state: 'ready' }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
      warm: async () => undefined,
      speak: async text => {
        lines.push(text);
        return { samples: new Float32Array(text.length * 160).fill(0.5), speakMs: 1 };
      },
    },
  };
};

export const started = async (options: Parameters<typeof rig>[0] = {}, record: object = chat) => {
  const fake = (options.speaker as FakeEmbedder | undefined) ?? new FakeEmbedder();
  const r = await rig({ ...options, speaker: fake });
  r.start(record);
  await r.talk(1_500);
  return { r, fake };
};
