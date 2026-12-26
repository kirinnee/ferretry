import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  CLASS_UNIT_SIZES,
  createOpusFrameCodec,
  type LinkClass,
  type OpusFrameCodec,
  type OpusNative,
  type StreamControl,
  UNIT_SAMPLES,
  encodeUplinkUnit,
} from '../../../contract/index.ts';
import type { CodecPort, StreamCodec } from '../../../daemon/lib/stream/opus.ts';

/**
 * A stand-in for the Voice host's Opus program, so a stream's tests need no WebAssembly: a packet's first byte says whether it
 * holds a voice (1) or silence (0), and decoding it gives the same loud or quiet samples every time. Encoding gives one packet of
 * the class's constant size per 40 ms frame, its first two bytes the frame's first sample, so a test can see what was encoded.
 */
const LOUD_SAMPLE = 12_000;
/** A voice 8 dB over the loud one (the person at the microphone, against a television across the room). */
const STRONG_SAMPLE = 30_000;

const quietPacket = (): Uint8Array => Uint8Array.of(0);
const loudPacket = (): Uint8Array => Uint8Array.of(1);
const strongPacket = (): Uint8Array => Uint8Array.of(2);
/** A voice of any loudness: the level (0-32767 samples) in the next two bytes. */
const levelPacket = (level: number): Uint8Array => Uint8Array.of(3, (level >> 8) & 0xff, level & 0xff);

/** One uplink unit of a class, as a phone sends it: a voice or silence, a control, the nonce it last saw. */
export const uplink = (
  linkClass: LinkClass,
  options: {
    loud?: boolean | 'strong';
    /** A voice at this sample level (overrides `loud`). */
    level?: number;
    control?: StreamControl;
    echo?: string | undefined;
    heard?: boolean;
    preRoll?: boolean;
  } = {},
): Uint8Array =>
  encodeUplinkUnit(linkClass, {
    packet:
      options.level !== undefined
        ? levelPacket(options.level)
        : options.loud === 'strong'
          ? strongPacket()
          : options.loud === true
            ? loudPacket()
            : quietPacket(),
    control: options.control ?? 'none',
    echo: options.echo,
    ...(options.heard === true ? { heard: true } : {}),
    ...(options.preRoll === true ? { preRoll: true } : {}),
  });

export interface FakeCodecs extends CodecPort {
  /** Every codec opened, in order. */
  readonly opened: { readonly linkClass: LinkClass; closed: boolean; readonly encoded: number[] }[];
  /** Makes the next decode (or every one) fail like a host that stopped. */
  failDecodes(): void;
  /** Makes encodes fail. */
  failEncodes(): void;
  /** Makes decodes answer fewer samples than the packets hold. */
  shortDecodes(): void;
  /** Holds every decode until `release` (a host that is busy), and answers them all then, in order. */
  holdDecodes(): { release(): void };
}

export function fakeCodecs(): FakeCodecs {
  let decodeFails = false;
  let encodeFails = false;
  let decodeShort = false;
  let held: Promise<void> | undefined;
  const opened: FakeCodecs['opened'] = [];
  return {
    opened,
    failDecodes: () => {
      decodeFails = true;
    },
    failEncodes: () => {
      encodeFails = true;
    },
    shortDecodes: () => {
      decodeShort = true;
    },
    holdDecodes: () => {
      let release: () => void = () => undefined;
      held = new Promise<void>(resolve => (release = resolve));
      return { release };
    },
    open(linkClass): StreamCodec {
      const record = { linkClass, closed: false, encoded: [] as number[] };
      opened.push(record);
      return {
        async decode(packets) {
          await held;
          if (decodeFails) throw new Error('the codec stopped');
          if (decodeShort) return new Int16Array(Math.max(0, packets.length * UNIT_SAMPLES - 1));
          const out = new Int16Array(packets.length * UNIT_SAMPLES);
          for (const [frame, packet] of packets.entries())
            if (packet[0] === 1 || packet[0] === 2 || packet[0] === 3) {
              const level =
                packet[0] === 3
                  ? ((packet[1] ?? 0) << 8) | (packet[2] ?? 0)
                  : packet[0] === 2
                    ? STRONG_SAMPLE
                    : LOUD_SAMPLE;
              for (let index = 0; index < UNIT_SAMPLES; index += 1)
                out[frame * UNIT_SAMPLES + index] = index % 2 === 0 ? level : -level;
            }
          return out;
        },
        async encode(samples) {
          if (encodeFails) throw new Error('the codec stopped');
          const frames = Math.ceil(samples.length / UNIT_SAMPLES);
          record.encoded.push(samples.length);
          return Array.from({ length: frames }, (_, frame) => {
            const packet = new Uint8Array(CLASS_UNIT_SIZES[linkClass].upOpusBytes);
            new DataView(packet.buffer).setInt16(0, samples[frame * UNIT_SAMPLES] ?? 0, true);
            return packet;
          });
        },
        close() {
          record.closed = true;
        },
      };
    },
  };
}

/** One real libopus codec (encoder and decoder) of a class: the machine's side of a stream, or a suite playing the phone. */
export function openRealCodec(linkClass: LinkClass): OpusFrameCodec {
  const require = createRequire(import.meta.url);
  const wasmBinary = readFileSync(require.resolve('opusscript/build/opusscript_native_wasm.wasm'));
  const native = (require('opusscript/build/opusscript_native_wasm.js') as (options: object) => OpusNative)({
    wasmBinary,
  });
  return createOpusFrameCodec(native, CLASS_UNIT_SIZES[linkClass].bitrate);
}

/**
 * The REAL libopus behind a stream, in this process: the very wrapper the Voice host's opus program runs, so a suite that drives a
 * stream from a real browser (WebCodecs or the worker on the other end) proves the two ends agree on the wire. No host, no thread.
 */
export function realCodecs(): CodecPort {
  return {
    open(linkClass) {
      const codec = openRealCodec(linkClass);
      return {
        decode: async packets => {
          const frames = packets.map(packet => codec.decode(packet));
          const out = new Int16Array(frames.reduce((sum, frame) => sum + frame.length, 0));
          let at = 0;
          for (const frame of frames) {
            out.set(frame, at);
            at += frame.length;
          }
          return out;
        },
        encode: async samples => {
          const frames = Math.ceil(samples.length / UNIT_SAMPLES);
          const padded = new Int16Array(frames * UNIT_SAMPLES);
          padded.set(samples);
          return Array.from({ length: frames }, (_, index) =>
            codec.encode(padded.subarray(index * UNIT_SAMPLES, (index + 1) * UNIT_SAMPLES)),
          );
        },
        close: () => codec.close(),
      };
    },
  };
}
