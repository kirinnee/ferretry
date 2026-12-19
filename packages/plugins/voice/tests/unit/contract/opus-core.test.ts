import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createOpusFrameCodec, type OpusNative, UNIT_SAMPLES } from '../../../contract/index.ts';

const require = createRequire(import.meta.url);
const wasmBinary = readFileSync(require.resolve('opusscript/build/opusscript_native_wasm.wasm'));
const load = (): OpusNative =>
  (require('opusscript/build/opusscript_native_wasm.js') as (o: object) => OpusNative)({ wasmBinary });

const sine = (index: number): number => Math.round(9_000 * Math.sin(index * 0.12));
const frame = (number: number, make: (index: number) => number): Int16Array =>
  Int16Array.from({ length: UNIT_SAMPLES }, (_, at) => make(number * UNIT_SAMPLES + at));

describe('the libopus wrapper (M: opusscript 0.1.1, libopus 1.4)', () => {
  test('constant bitrate: every packet of a class is one length, silence and noise included', () => {
    for (const [bitrate, bytes] of [
      [32_000, 160],
      [16_000, 80],
    ] as const) {
      const codec = createOpusFrameCodec(load(), bitrate);
      const sizes = new Set<number>();
      for (let number = 0; number < 100; number += 1) {
        const make =
          number % 3 === 0 ? () => 0 : number % 3 === 1 ? sine : () => Math.round((Math.random() - 0.5) * 20_000);
        sizes.add(codec.encode(frame(number, make)).length);
      }
      expect([...sizes]).toEqual([bytes]);
      codec.close();
    }
  });

  test('a decoded packet is the speech it was made from (a sine comes back, delayed, not as noise)', () => {
    const codec = createOpusFrameCodec(load(), 32_000);
    const out: number[] = [];
    for (let number = 0; number < 10; number += 1) {
      const decoded = codec.decode(codec.encode(frame(number, sine)));
      expect(decoded.length).toBe(UNIT_SAMPLES);
      out.push(...decoded);
    }
    let best = Infinity;
    for (let lag = 0; lag < 300; lag += 1) {
      let error = 0;
      for (let at = 1_000; at < 5_000; at += 1) error += ((out[at + lag] ?? 0) - sine(at)) ** 2;
      best = Math.min(best, error / 4_000);
    }
    expect(best).toBeLessThan((9_000 * 9_000) / 2 / 100);
    codec.close();
  });

  test('refuses a frame of the wrong length and a closed codec', () => {
    const codec = createOpusFrameCodec(load(), 32_000);
    expect(() => codec.encode(new Int16Array(100))).toThrow();
    codec.close();
    expect(() => codec.encode(new Int16Array(UNIT_SAMPLES))).toThrow();
  });
});
