import { CLASS_UNIT_SIZES, createOpusFrameCodec, UNIT_SAMPLES, type OpusNative } from '../../../contract/index.ts';

/**
 * What `fyd --check` asks of the Opus program besides starting: turn one 40 ms frame of a tone into a packet and the packet back
 * into a whole frame, on the libopus module this binary loaded. It proves the embedded WebAssembly is really in the binary, reads
 * back as the pinned bytes and runs, which "the worker started" alone does not (the .wasm is read only at the first use).
 * It throws a sentence naming what failed (never a sound); the codec is closed either way.
 */
export function opusSelftest(native: OpusNative): void {
  const codec = createOpusFrameCodec(native, CLASS_UNIT_SIZES.clean.bitrate);
  try {
    const tone = Int16Array.from({ length: UNIT_SAMPLES }, (_, index) => Math.round(8_000 * Math.sin(index * 0.09)));
    const packet = codec.encode(tone);
    if (packet.length !== CLASS_UNIT_SIZES.clean.upOpusBytes)
      throw new Error('the Opus encoder gave a packet of the wrong size');
    if (codec.decode(packet).length !== UNIT_SAMPLES)
      throw new Error('the Opus decoder gave a frame of the wrong size');
  } finally {
    codec.close();
  }
}
