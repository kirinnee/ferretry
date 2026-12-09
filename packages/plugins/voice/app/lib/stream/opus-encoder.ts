import { CLASS_UNIT_SIZES, type LinkClass, UNIT_MS, UNIT_SAMPLES } from '../../../contract/index.ts';
import { browserOpusEnvironment, encoderConfig, type OpusEnvironment, PROBE_DEADLINE_MS, within } from './opus-env.ts';

/**
 * THE PHONE'S OPUS ENCODER: one 40 ms frame of 16 kHz samples in, one constant-length packet out, in order. WebCodecs first (it
 * costs the phone nothing), checked at the start: a browser whose encoder does not make the class's own packet size (a
 * bitrate mode it ignores, a longer frame) is not used, because a packet larger than its unit is a protocol error and a size
 * that wanders tells a relay when someone speaks. Then the same libopus the machine runs, in a worker.
 */
export interface PacketEncoder {
  /** The frame must be 640 samples. The packet is `CLASS_UNIT_SIZES[class].upOpusBytes` bytes whatever the frame holds. */
  encode(samples: Int16Array): Promise<Uint8Array>;
  readonly engine: 'webcodecs' | 'wasm';
  close(): void;
}

/** The test frames an encoder must answer at the class size before it is trusted: silence, a tone, and noise. */
const probeFrames = (): Int16Array[] => [
  new Int16Array(UNIT_SAMPLES),
  Int16Array.from({ length: UNIT_SAMPLES }, (_, at) => Math.round(9_000 * Math.sin(at * 0.2))),
  Int16Array.from({ length: UNIT_SAMPLES }, (_, at) => ((at * 7_919) % 20_001) - 10_000),
];

/**
 * Opens the best encoder this browser has for the class. Rejects only when neither WebCodecs nor the worker works. WebCodecs gets
 * `deadlineMs` (500 ms) in all to prove itself: an encoder that holds its output (lookahead, a frame it buffers) must not leave
 * the microphone pending for good, so a late one is closed and the worker is used.
 */
export async function createPacketEncoder(
  linkClass: LinkClass,
  environment: OpusEnvironment = browserOpusEnvironment(),
  deadlineMs: number = PROBE_DEADLINE_MS,
): Promise<PacketEncoder> {
  const wanted = CLASS_UNIT_SIZES[linkClass].upOpusBytes;
  const api = environment.webCodecs;
  if (api !== undefined) {
    const tried: { candidate?: PacketEncoder; lost?: true } = {}; // a closure fills it, so the compiler cannot narrow it away
    const prove = async (): Promise<PacketEncoder | undefined> => {
      if (!(await api.isEncoderSupported(encoderConfig(linkClass)))) return undefined;
      if (tried.lost) return undefined; // the deadline passed while the support check was out: make nothing that no one will close
      const candidate = openWebCodecsEncoder(api, linkClass);
      tried.candidate = candidate;
      for (const frame of probeFrames()) if ((await candidate.encode(frame)).length !== wanted) throw new Error('size');
      return candidate;
    };
    try {
      const proven = await within(prove(), deadlineMs);
      if (proven !== undefined) return proven;
    } catch {
      // This browser's WebCodecs will not do, or was too slow to say: the worker is the way.
    }
    tried.lost = true;
    tried.candidate?.close();
  }
  const wasm = await environment.openWasm(linkClass);
  return {
    engine: 'wasm',
    encode: async samples => await wasm.encode(samples),
    close: () => wasm.close(),
  };
}

function openWebCodecsEncoder(api: NonNullable<OpusEnvironment['webCodecs']>, linkClass: LinkClass): PacketEncoder {
  const waiting: { resolve(packet: Uint8Array): void; reject(error: Error): void }[] = [];
  const failAll = (error: Error): void => {
    for (const pending of waiting.splice(0)) pending.reject(error);
  };
  let closed = false;
  const encoder = api.createEncoder({
    output: chunk => {
      const packet = new Uint8Array(chunk.byteLength);
      chunk.copyTo(packet);
      waiting.shift()?.resolve(packet);
    },
    error: () => failAll(new Error('the sound encoder failed')),
  });
  encoder.configure(encoderConfig(linkClass));
  let at = 0;
  return {
    engine: 'webcodecs',
    encode: async samples => {
      if (closed) throw new Error('the sound encoder is closed');
      if (samples.length !== UNIT_SAMPLES) throw new Error('a frame is 640 samples');
      return await new Promise<Uint8Array>((resolve, reject) => {
        waiting.push({ resolve, reject });
        try {
          encoder.encode(api.audioData(samples, at * UNIT_MS * 1_000));
          at += 1;
        } catch (error) {
          waiting.pop();
          reject(error instanceof Error ? error : new Error('the sound encoder failed'));
        }
      });
    },
    close: () => {
      if (closed) return;
      closed = true;
      failAll(new Error('the sound encoder is closed'));
      try {
        encoder.close();
      } catch {
        // Already closed by an error.
      }
    },
  };
}
