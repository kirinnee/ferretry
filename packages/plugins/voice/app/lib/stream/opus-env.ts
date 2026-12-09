/**
 * WHAT THE BROWSER GIVES THE OPUS CODEC, narrowed to what the stream touches, so a suite can stand one in (V-2).
 *
 * Two ways to make and read Opus, tried in this order:
 *  1. WebCodecs `AudioEncoder` / `AudioDecoder` (Chrome on Android from 94; Safari and iOS from 26: D, caniuse + Apple's release
 *     notes; NOT measured on a device, G). Constant bitrate, no DTX.
 *  2. The same libopus the machine runs (opusscript 0.1.1, WebAssembly) in a worker of its own, for a browser with no WebCodecs
 *     Opus (iOS 18 and older), or one whose encoder will not make the class's constant packet size (checked when the encoder is
 *     made, see `opus-encoder.ts`).
 */
import { CLASS_UNIT_SIZES, type LinkClass, STREAM_SAMPLE_RATE, UNIT_MS } from '../../../contract/index.ts';
import { trustedWorkerUrl } from '../../shell-voice.ts';

/** The libopus WebAssembly codec, in a worker: one frame at a time, in order. */
export interface WasmOpus {
  encode(samples: Int16Array): Promise<Uint8Array>;
  decode(packet: Uint8Array): Promise<Int16Array>;
  close(): void;
}

/** The slice of WebCodecs' `AudioEncoder` this file touches. */
interface EncoderLike {
  configure(config: object): void;
  encode(data: unknown): void;
  close(): void;
}
interface DecoderLike {
  configure(config: object): void;
  decode(chunk: unknown): void;
  close(): void;
}
/** An `EncodedAudioChunk`, as the encoder hands it over. */
interface EncodedChunkLike {
  readonly byteLength: number;
  copyTo(destination: Uint8Array): void;
}
/** An `AudioData`, as the decoder hands it over. */
interface AudioDataLike {
  readonly numberOfFrames: number;
  copyTo(destination: Float32Array, options: { planeIndex: number; format: 'f32-planar' }): void;
  close(): void;
}

/** The constructors of WebCodecs, or `undefined` where the browser has none. */
interface WebCodecsApi {
  readonly isEncoderSupported: (config: object) => Promise<boolean>;
  readonly isDecoderSupported: (config: object) => Promise<boolean>;
  readonly createEncoder: (init: {
    output: (chunk: EncodedChunkLike) => void;
    error: (error: unknown) => void;
  }) => EncoderLike;
  readonly createDecoder: (init: {
    output: (data: AudioDataLike) => void;
    error: (error: unknown) => void;
  }) => DecoderLike;
  /** One 40 ms frame of 16-bit samples as the encoder's input, at `timestampUs`. */
  readonly audioData: (samples: Int16Array, timestampUs: number) => unknown;
  /** One packet as the decoder's input, at `timestampUs`. */
  readonly chunk: (packet: Uint8Array, timestampUs: number) => unknown;
}

export interface OpusEnvironment {
  readonly webCodecs: WebCodecsApi | undefined;
  /** Opens the WebAssembly codec for a class (a worker); rejects when the browser cannot. */
  openWasm(linkClass: LinkClass): Promise<WasmOpus>;
}

/** How long a browser's WebCodecs gets to prove itself (the support check and the probe frames) before the worker is used instead. */
export const PROBE_DEADLINE_MS = 500;

/** The work's answer, or a rejection once `ms` has passed (the work itself is left to settle on its own: it is closed by its caller). */
export async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the sound codec did not answer in time')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One real 40 ms Opus packet (class A, 80 bytes, a tone), made by the same libopus the machine runs: a WebCodecs decoder is trusted
 * only if it turns this into the 640 samples a 40 ms packet holds at the stream's rate.
 */
export const PROBE_PACKET: Uint8Array = Uint8Array.from(
  '534100d95ddc0296ecedf230153650df2d282e0fb8e44c818d8d1f86ca98e2b88509dec366a6d7d906d608dd213520f3521f270c561d6e73bafd06e82552608257e7092df3461a32cc66bf07c6b0f010'.match(
    /../gu,
  ) ?? [],
  pair => Number.parseInt(pair, 16),
);

/** The WebCodecs encoder configuration of a class: constant bitrate, 40 ms frames, no DTX, tuned for speech. */
export const encoderConfig = (linkClass: LinkClass): object => ({
  codec: 'opus',
  sampleRate: STREAM_SAMPLE_RATE,
  numberOfChannels: 1,
  bitrate: CLASS_UNIT_SIZES[linkClass].bitrate,
  bitrateMode: 'constant',
  opus: { application: 'voip', signal: 'voice', frameDuration: UNIT_MS * 1_000, format: 'opus', usedtx: false },
});

/** The WebCodecs decoder configuration: Opus at the stream's rate, one channel. */
export const decoderConfig = (): object => ({ codec: 'opus', sampleRate: STREAM_SAMPLE_RATE, numberOfChannels: 1 });

/** The real browser: WebCodecs where it has Opus, and the worker for the WebAssembly codec. */
export function browserOpusEnvironment(): OpusEnvironment {
  const scope = globalThis as unknown as {
    AudioEncoder?: {
      new (init: object): EncoderLike;
      isConfigSupported(config: object): Promise<{ supported?: boolean }>;
    };
    AudioDecoder?: {
      new (init: object): DecoderLike;
      isConfigSupported(config: object): Promise<{ supported?: boolean }>;
    };
    AudioData?: new (init: object) => unknown;
    EncodedAudioChunk?: new (init: object) => unknown;
  };
  const { AudioEncoder, AudioDecoder, AudioData, EncodedAudioChunk } = scope;
  const webCodecs: WebCodecsApi | undefined =
    AudioEncoder === undefined ||
    AudioDecoder === undefined ||
    AudioData === undefined ||
    EncodedAudioChunk === undefined
      ? undefined
      : {
          isEncoderSupported: async config => (await AudioEncoder.isConfigSupported(config)).supported === true,
          isDecoderSupported: async config => (await AudioDecoder.isConfigSupported(config)).supported === true,
          createEncoder: init => new AudioEncoder(init),
          createDecoder: init => new AudioDecoder(init),
          audioData: (samples, timestampUs) =>
            new AudioData({
              format: 's16',
              sampleRate: STREAM_SAMPLE_RATE,
              numberOfFrames: samples.length,
              numberOfChannels: 1,
              timestamp: timestampUs,
              data: samples,
            }),
          chunk: (packet, timestampUs) =>
            new EncodedAudioChunk({ type: 'key', timestamp: timestampUs, duration: UNIT_MS * 1_000, data: packet }),
        };
  return {
    webCodecs,
    openWasm: async linkClass => await openWasmWorker(linkClass),
  };
}

type WasmReply =
  | { readonly id: number; readonly ok: true; readonly packet?: Uint8Array; readonly samples?: Int16Array }
  | { readonly id: number; readonly ok: false };

/**
 * Where the build put the WebAssembly worker. The page's entry (`app/index.ts`) gives a loader for `opus-assets.ts`, the one
 * module that names the bundler's `?worker&url` query, so a suite or a scene bundle that loads this file never needs a bundler.
 */
let workerUrlLoader: (() => Promise<string>) | undefined;
export const provideOpusWorker = (load: (() => Promise<string>) | undefined): void => {
  workerUrlLoader = load;
};

/** The WebAssembly codec in its own module worker (`worker/opus-worker.ts`), started through the `fy-worker` policy. */
async function openWasmWorker(linkClass: LinkClass): Promise<WasmOpus> {
  if (workerUrlLoader === undefined) throw new Error('this build has no sound worker');
  const worker = new Worker(trustedWorkerUrl(await workerUrlLoader()), { type: 'module', name: 'fy-opus' });
  const waiting = new Map<number, { resolve(reply: WasmReply): void; reject(error: Error): void }>();
  let next = 0;
  const fail = (error: Error): void => {
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
  };
  worker.onmessage = (event: MessageEvent<WasmReply>) => {
    const pending = waiting.get(event.data.id);
    waiting.delete(event.data.id);
    if (event.data.ok) pending?.resolve(event.data);
    else pending?.reject(new Error('the sound codec failed'));
  };
  worker.onerror = () => fail(new Error('the sound codec worker stopped'));
  const call = async (request: object, transfer: Transferable[] = []): Promise<WasmReply> =>
    await new Promise((resolve, reject) => {
      next += 1;
      waiting.set(next, { resolve, reject });
      worker.postMessage({ ...request, id: next }, transfer);
    });
  await call({ kind: 'open', class: linkClass });
  return {
    encode: async samples => {
      const copy = samples.slice();
      const reply = await call({ kind: 'encode', samples: copy }, [copy.buffer]);
      if (reply.ok && reply.packet !== undefined) return reply.packet;
      throw new Error('the sound codec made no packet');
    },
    decode: async packet => {
      const copy = packet.slice();
      const reply = await call({ kind: 'decode', packet: copy }, [copy.buffer]);
      if (reply.ok && reply.samples !== undefined) return reply.samples;
      throw new Error('the sound codec made no samples');
    },
    close: () => {
      fail(new Error('the sound codec was closed'));
      worker.terminate();
    },
  };
}
