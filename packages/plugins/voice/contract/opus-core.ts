/**
 * THE ONE libopus WRAPPER of the voice stream, shared by the machine (the Voice host's opus program) and the phone (the
 * WebAssembly fallback worker, for a browser with no WebCodecs Opus). It drives the Emscripten module of `opusscript` 0.1.1
 * (libopus 1.4) exactly as that package's own class does, but takes the module as an argument so each side loads the `.wasm`
 * bytes its own way (a file embedded in `fyd`, an asset URL in the browser) and no `Buffer` is needed.
 *
 * CONSTANT BITRATE, NO DTX (PLAN §3.3): VBR is switched off, so every 40 ms packet of a class has the same length, silence
 * included (M: 160 B at 32 kbps, 80 B at 16 kbps, for tone, noise and zeros alike). That constant shape is what keeps a relay from
 * learning when anyone speaks. libopus has no DTX unless asked, and nothing here asks.
 */
import { STREAM_SAMPLE_RATE, UNIT_SAMPLES } from './stream.ts';

/** The pieces of opusscript's Emscripten module this file touches. */
export interface OpusNative {
  OpusScriptHandler: new (rate: number, channels: number, application: number) => OpusHandler;
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  readonly HEAPU8: Uint8Array;
  readonly HEAPU16: Uint16Array;
}

interface OpusHandler {
  _encode(input: number, bytes: number, output: number, frameSize: number): number;
  _decode(input: number, bytes: number, output: number): number;
  _encoder_ctl(ctl: number, value: number): number;
}

/** What opusscript calls `Application.VOIP`: tuned for speech. */
const APPLICATION_VOIP = 2048;
const CTL_SET_BITRATE = 4002;
const CTL_SET_VBR = 4006;
const MAX_FRAME_SAMPLES = (48_000 * 60) / 1000;
const MAX_PACKET_BYTES = 1276 * 3;

export class OpusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpusError';
  }
}

/** One encoder and one decoder at 16 kHz mono, one 640-sample (40 ms) frame at a time. */
export interface OpusFrameCodec {
  /** One 40 ms frame of 16 kHz samples in, one constant-length packet out. */
  encode(samples: Int16Array): Uint8Array;
  /** One packet in, its 16 kHz samples out (a 40 ms packet gives 640). */
  decode(packet: Uint8Array): Int16Array;
  close(): void;
}

/** Builds the codec over a loaded module. `bitrate` is bits per second; the encoder is constant-bitrate. */
export function createOpusFrameCodec(native: OpusNative, bitrate: number): OpusFrameCodec {
  const encoder = new native.OpusScriptHandler(STREAM_SAMPLE_RATE, 1, APPLICATION_VOIP);
  const decoder = new native.OpusScriptHandler(STREAM_SAMPLE_RATE, 1, APPLICATION_VOIP);
  const check = (code: number, what: string): number => {
    if (code < 0) throw new OpusError(`opus ${what} failed (${code})`);
    return code;
  };
  check(encoder._encoder_ctl(CTL_SET_BITRATE, bitrate), 'bitrate');
  check(encoder._encoder_ctl(CTL_SET_VBR, 0), 'constant bitrate');
  // The module's own buffer layout, copied from opusscript (`opusscript/index.js`, the constructor) QUIRK AND ALL: a pointer is a BYTE
  // offset into the heap, but a `HEAPU16.subarray(pointer, …)` view addresses 16-bit elements, so it starts at byte 2 × pointer, which is
  // OUTSIDE the malloc'd block. The code then hands the module that view's `.byteOffset`, and writes and reads through the very same
  // view, so the two halves agree and the bytes land and come back where they were put. Fixing one half (a view at the pointer, or a
  // pointer at the view's offset) without the other would corrupt the heap; leave both as they are, or change both together.
  const samplesLength = MAX_FRAME_SAMPLES * 2;
  const inSamplesPointer = native._malloc(samplesLength);
  const inSamples = native.HEAPU16.subarray(inSamplesPointer, inSamplesPointer + samplesLength);
  const inOpusPointer = native._malloc(MAX_PACKET_BYTES);
  const inOpus = native.HEAPU8.subarray(inOpusPointer, inOpusPointer + MAX_PACKET_BYTES);
  const outOpusPointer = native._malloc(MAX_PACKET_BYTES);
  const outOpus = native.HEAPU8.subarray(outOpusPointer, outOpusPointer + MAX_PACKET_BYTES);
  const outSamplesPointer = native._malloc(samplesLength);
  const outSamples = native.HEAPU16.subarray(outSamplesPointer, outSamplesPointer + samplesLength);
  let closed = false;
  return {
    encode(samples) {
      if (closed) throw new OpusError('the opus codec is closed');
      if (samples.length !== UNIT_SAMPLES) throw new OpusError(`an opus frame holds ${UNIT_SAMPLES} samples`);
      const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
      inSamples.set(bytes);
      const length = check(encoder._encode(inSamples.byteOffset, bytes.length, outOpusPointer, UNIT_SAMPLES), 'encode');
      return Uint8Array.from(outOpus.subarray(0, length));
    },
    decode(packet) {
      if (closed) throw new OpusError('the opus codec is closed');
      if (packet.length === 0 || packet.length > MAX_PACKET_BYTES)
        throw new OpusError('an opus packet is the wrong size');
      inOpus.set(packet);
      const count = check(decoder._decode(inOpusPointer, packet.length, outSamples.byteOffset), 'decode');
      const bytes = Uint8Array.from(outSamples.subarray(0, count * 2));
      return new Int16Array(bytes.buffer, 0, count);
    },
    close() {
      if (closed) return;
      closed = true;
      native._free(inSamplesPointer);
      native._free(inOpusPointer);
      native._free(outOpusPointer);
      native._free(outSamplesPointer);
    },
  };
}
