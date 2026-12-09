import { STREAM_SAMPLE_RATE, UNIT_MS, UNIT_SAMPLES } from '../../../contract/index.ts';
import {
  browserOpusEnvironment,
  decoderConfig,
  type OpusEnvironment,
  PROBE_DEADLINE_MS,
  PROBE_PACKET,
  within,
} from './opus-env.ts';

/**
 * THE PHONE'S OPUS DECODER: one packet in, 640 floats (40 ms at 16 kHz, in [-1, 1]) out, in order. WebCodecs where the browser
 * has Opus, else the same libopus the machine runs, in a worker.
 */
export interface PacketDecoder {
  decode(packet: Uint8Array): Promise<Float32Array>;
  readonly engine: 'webcodecs' | 'wasm';
  close(): void;
}

/**
 * Opens the best decoder this browser has. WebCodecs is used only once it has turned one known packet into the 640 samples a 40 ms
 * packet holds at the stream's rate, within `deadlineMs` (500 ms): several decoders answer at 48 kHz whatever rate they were
 * asked for, which would fail every line of the reply voice. Anything else uses the worker.
 */
export async function createPacketDecoder(
  environment: OpusEnvironment = browserOpusEnvironment(),
  deadlineMs: number = PROBE_DEADLINE_MS,
): Promise<PacketDecoder> {
  const api = environment.webCodecs;
  if (api !== undefined) {
    const tried: { candidate?: PacketDecoder; lost?: true } = {}; // a closure fills it, so the compiler cannot narrow it away
    const prove = async (): Promise<PacketDecoder | undefined> => {
      if (!(await api.isDecoderSupported(decoderConfig()))) return undefined;
      if (tried.lost) return undefined; // the deadline passed while the support check was out: make nothing that no one will close
      const candidate = openWebCodecsDecoder(api);
      tried.candidate = candidate;
      await candidate.decode(PROBE_PACKET); // refuses anything but 640 samples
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
  // A decoder reads any packet whatever its bitrate: the class only sets what the worker's ENCODER would do, which this never uses.
  const wasm = await environment.openWasm('clean');
  return {
    engine: 'wasm',
    decode: async packet => {
      const samples = await wasm.decode(packet);
      return Float32Array.from(samples, sample => sample / 32768);
    },
    close: () => wasm.close(),
  };
}

function openWebCodecsDecoder(api: NonNullable<OpusEnvironment['webCodecs']>): PacketDecoder {
  const waiting: { resolve(samples: Float32Array): void; reject(error: Error): void }[] = [];
  const failAll = (error: Error): void => {
    for (const pending of waiting.splice(0)) pending.reject(error);
  };
  let closed = false;
  const decoder = api.createDecoder({
    output: data => {
      const samples = new Float32Array(data.numberOfFrames);
      data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
      data.close();
      waiting.shift()?.resolve(samples);
    },
    error: () => failAll(new Error('the sound decoder failed')),
  });
  decoder.configure(decoderConfig());
  let at = 0;
  return {
    engine: 'webcodecs',
    decode: async packet => {
      if (closed) throw new Error('the sound decoder is closed');
      const samples = await new Promise<Float32Array>((resolve, reject) => {
        waiting.push({ resolve, reject });
        try {
          decoder.decode(api.chunk(packet, at * UNIT_MS * 1_000));
          at += 1;
        } catch (error) {
          waiting.pop();
          reject(error instanceof Error ? error : new Error('the sound decoder failed'));
        }
      });
      // A 40 ms packet is 640 samples at the stream's rate; a decoder that answers at another size is refused, never played.
      if (samples.length !== UNIT_SAMPLES)
        throw new Error(`the sound decoder did not answer at ${STREAM_SAMPLE_RATE} Hz`);
      return samples;
    },
    close: () => {
      if (closed) return;
      closed = true;
      failAll(new Error('the sound decoder is closed'));
      try {
        decoder.close();
      } catch {
        // Already closed by an error.
      }
    },
  };
}
