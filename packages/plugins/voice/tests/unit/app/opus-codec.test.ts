import { describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import { advanceBy, advanceUntil } from '../../support/app/clock-until.ts';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { CLASS_UNIT_SIZES, type OpusNative, UNIT_SAMPLES } from '../../../contract/index.ts';
import { createPacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { createPacketEncoder } from '../../../app/lib/stream/opus-encoder.ts';
import { type OpusEnvironment, PROBE_PACKET, type WasmOpus } from '../../../app/lib/stream/opus-env.ts';
import { wasmWorker, type WasmAnswer, type WasmRequest } from '../../../app/lib/stream/opus-wasm.ts';

/**
 * The phone's Opus: the worker's logic runs here against the REAL libopus (the same .wasm the browser fetches, the same wrapper the
 * machine uses); WebCodecs is a stand-in object, because bun has none and a device was not measured (G).
 */
const require = createRequire(import.meta.url);
const wasmBinary = readFileSync(require.resolve('opusscript/build/opusscript_native_wasm.wasm'));
const load = async (): Promise<OpusNative> =>
  (require('opusscript/build/opusscript_native_wasm.js') as (o: object) => OpusNative)({ wasmBinary });

const sine = (shift: number): Int16Array =>
  Int16Array.from({ length: UNIT_SAMPLES }, (_, at) => Math.round(9_000 * Math.sin((shift + at) * 0.12)));

/** The real worker logic as the `WasmOpus` the page talks to. */
function realWasm(): OpusEnvironment['openWasm'] {
  return async linkClass => {
    const worker = wasmWorker(load);
    let id = 0;
    const call = async (request: Record<string, unknown>): Promise<Extract<WasmAnswer, { ok: true }>> => {
      id += 1;
      const answer = await worker({ ...request, id } as WasmRequest);
      if (!answer.ok) throw new Error('the sound worker failed');
      return answer;
    };
    await call({ kind: 'open', class: linkClass });
    const wasm: WasmOpus = {
      encode: async samples => (await call({ kind: 'encode', samples })).packet as Uint8Array,
      decode: async packet => (await call({ kind: 'decode', packet })).samples as Int16Array,
      close: () => undefined,
    };
    return wasm;
  };
}

const noWebCodecs: OpusEnvironment = { webCodecs: undefined, openWasm: realWasm() };

describe('the worker logic, with the real libopus', () => {
  test('open, then encode and decode in order: a constant packet size per class, and the sound comes back', async () => {
    for (const linkClass of ['clean', 'a'] as const) {
      const encoder = await createPacketEncoder(linkClass, noWebCodecs);
      expect(encoder.engine).toBe('wasm');
      const decoder = await createPacketDecoder(noWebCodecs);
      const sizes = new Set<number>();
      const heard: number[] = [];
      for (let number = 0; number < 12; number += 1) {
        const packet = await encoder.encode(
          number % 4 === 3 ? new Int16Array(UNIT_SAMPLES) : sine(number * UNIT_SAMPLES),
        );
        sizes.add(packet.length);
        const out = await decoder.decode(packet);
        expect(out).toHaveLength(UNIT_SAMPLES);
        heard.push(...out);
      }
      expect([...sizes]).toEqual([CLASS_UNIT_SIZES[linkClass].upOpusBytes]);
      expect(heard.some(sample => Math.abs(sample) > 0.1)).toBe(true);
      encoder.close();
      decoder.close();
    }
  });

  test('a request before open, a bad frame and a bad packet are answered "not ok" and the worker goes on', async () => {
    const worker = wasmWorker(load);
    expect(await worker({ id: 1, kind: 'encode', samples: new Int16Array(UNIT_SAMPLES) })).toEqual({
      id: 1,
      ok: false,
    });
    expect((await worker({ id: 2, kind: 'open', class: 'clean' })).ok).toBe(true);
    expect(await worker({ id: 3, kind: 'encode', samples: new Int16Array(5) })).toEqual({ id: 3, ok: false });
    expect(await worker({ id: 4, kind: 'decode', packet: new Uint8Array(0) })).toEqual({ id: 4, ok: false });
    expect((await worker({ id: 5, kind: 'encode', samples: new Int16Array(UNIT_SAMPLES) })).ok).toBe(true);
  });

  test('requests sent without waiting are answered in the order they were sent', async () => {
    const worker = wasmWorker(load);
    const answers = await Promise.all([
      worker({ id: 1, kind: 'open', class: 'a' }),
      worker({ id: 2, kind: 'encode', samples: sine(0) }),
      worker({ id: 3, kind: 'encode', samples: sine(640) }),
    ]);
    expect(answers.map(answer => answer.ok)).toEqual([true, true, true]);
    expect((answers[1] as { packet?: Uint8Array }).packet).toHaveLength(80);
  });
});

/** A WebCodecs stand-in whose encoder makes packets of `size` bytes, and whose decoder answers `frames` samples. */
function webCodecs(options: {
  size: number;
  supported?: boolean;
  frames?: number;
  log?: string[];
  /** The encoder and the decoder take their input and never answer (a browser that buffers). */
  silent?: boolean;
  /** Writes the decoded sound (default: 0.5 everywhere). */
  fill?: (destination: Float32Array) => void;
}) {
  const { size, supported = true, frames = UNIT_SAMPLES, log = [], silent = false } = options;
  const fill = options.fill ?? ((destination: Float32Array) => void destination.fill(0.5));
  const api: NonNullable<OpusEnvironment['webCodecs']> = {
    isEncoderSupported: async () => supported,
    isDecoderSupported: async () => supported,
    createEncoder: init => ({
      configure: config => void log.push(JSON.stringify(config)),
      encode: () => {
        if (!silent) init.output({ byteLength: size, copyTo: destination => destination.fill(9) });
      },
      close: () => void log.push('encoder closed'),
    }),
    createDecoder: init => ({
      configure: () => undefined,
      decode: () => {
        if (!silent)
          init.output({
            numberOfFrames: frames,
            copyTo: destination => fill(destination),
            close: () => undefined,
          });
      },
      close: () => void log.push('decoder closed'),
    }),
    audioData: samples => samples,
    chunk: packet => packet,
  };
  return { api, log };
}

describe('WebCodecs first, the worker when it will not do', () => {
  test('a browser whose encoder makes the class size is used, configured constant-bitrate with no DTX', async () => {
    const { api, log } = webCodecs({ size: CLASS_UNIT_SIZES.clean.upOpusBytes });
    const encoder = await createPacketEncoder('clean', { webCodecs: api, openWasm: realWasm() });
    expect(encoder.engine).toBe('webcodecs');
    expect(JSON.parse(log[0] as string)).toMatchObject({
      bitrate: 32_000,
      bitrateMode: 'constant',
      opus: { usedtx: false },
    });
    expect(await encoder.encode(new Int16Array(UNIT_SAMPLES))).toHaveLength(160);
    encoder.close();
  });

  test('one whose packets are not the class size (a variable bitrate it ignores) is closed and the worker is used', async () => {
    const { api, log } = webCodecs({ size: 37 });
    const encoder = await createPacketEncoder('clean', { webCodecs: api, openWasm: realWasm() });
    expect(encoder.engine).toBe('wasm');
    expect(log).toContain('encoder closed');
    expect(await encoder.encode(new Int16Array(UNIT_SAMPLES))).toHaveLength(160);
  });

  test('one that does not support Opus at all, or has no WebCodecs, uses the worker', async () => {
    const { api } = webCodecs({ size: 80, supported: false });
    expect((await createPacketEncoder('a', { webCodecs: api, openWasm: realWasm() })).engine).toBe('wasm');
    expect((await createPacketDecoder({ webCodecs: api, openWasm: realWasm() })).engine).toBe('wasm');
  });

  test('RED→GREEN B5-7 (before: a decoder that answered at 48 kHz, as Android’s does, went to the worker, which the page’s CSP stops, so nothing played): it is kept and brought down to 16 kHz', async () => {
    const at48 = webCodecs({
      size: 80,
      frames: 1_920,
      fill: destination => {
        for (let at = 0; at < destination.length; at += 1) destination[at] = at;
      },
    });
    const decoder = await createPacketDecoder({
      webCodecs: at48.api,
      openWasm: async () => {
        throw new Error('the worker must not be needed');
      },
    });
    expect(decoder.engine).toBe('webcodecs');
    const samples = await decoder.decode(new Uint8Array(80));
    expect(samples).toHaveLength(UNIT_SAMPLES);
    // Every third sample of the 48 kHz answer: the 16 kHz sound, nothing invented.
    expect([samples[0], samples[1], samples[639]]).toEqual([0, 3, 1_917]);
    const at32 = webCodecs({ size: 80, frames: 1_280 });
    expect(
      await (await createPacketDecoder({ webCodecs: at32.api, openWasm: realWasm() })).decode(new Uint8Array(80)),
    ).toHaveLength(UNIT_SAMPLES);
  });

  test('a decoder that answers at a rate that is not a whole multiple of 16 kHz is closed at open and the worker takes over', async () => {
    const wrong = webCodecs({ size: 80, frames: 960 });
    const decoder = await createPacketDecoder({ webCodecs: wrong.api, openWasm: realWasm() });
    expect(decoder.engine).toBe('wasm');
    expect(wrong.log).toContain('decoder closed');
    expect(await decoder.decode(PROBE_PACKET)).toHaveLength(UNIT_SAMPLES);
  });

  test('one that answers right is used (the probe packet is a real 40 ms packet), and a closed one refuses', async () => {
    const right = webCodecs({ size: 80 });
    const ok = await createPacketDecoder({ webCodecs: right.api, openWasm: realWasm() });
    expect(ok.engine).toBe('webcodecs');
    expect(await ok.decode(new Uint8Array(80))).toHaveLength(UNIT_SAMPLES);
    ok.close();
    expect(right.log).toContain('decoder closed');
    await expect(ok.decode(new Uint8Array(80))).rejects.toThrow('closed');
    // The packet the probe uses is a real one: the real libopus turns it into 40 ms.
    expect(await (await createPacketDecoder(noWebCodecs)).decode(PROBE_PACKET)).toHaveLength(UNIT_SAMPLES);
  });

  test('RED→GREEN (before: the mic start hung): an encoder that holds its output is closed at the deadline and the worker is used', async () => {
    const { api, log } = webCodecs({ size: 80, silent: true });
    const encoder = await createPacketEncoder('a', { webCodecs: api, openWasm: realWasm() }, 20);
    expect(encoder.engine).toBe('wasm');
    expect(log).toContain('encoder closed');
    expect(await encoder.encode(new Int16Array(UNIT_SAMPLES))).toHaveLength(80);
  });

  test('RED→GREEN: a decoder that never answers its probe is closed at the deadline and the worker is used', async () => {
    const { api, log } = webCodecs({ size: 80, silent: true });
    const decoder = await createPacketDecoder({ webCodecs: api, openWasm: realWasm() }, 20);
    expect(decoder.engine).toBe('wasm');
    expect(log).toContain('decoder closed');
  });

  test('a support check that never answers is also bounded by the deadline', async () => {
    const { api } = webCodecs({ size: 80 });
    const hung = { ...api, isEncoderSupported: () => new Promise<boolean>(() => undefined) };
    expect((await createPacketEncoder('a', { webCodecs: hung, openWasm: realWasm() }, 20)).engine).toBe('wasm');
  });

  test('RED→GREEN (before: a codec made after the deadline was never closed): a support check that answers after the deadline makes no encoder or decoder to leak', async () => {
    const clock = installManualClock();
    try {
      const { api, log } = webCodecs({ size: 80 });
      const late = (): Promise<boolean> => new Promise(resolve => setTimeout(() => resolve(true), 60));
      const slow = { ...api, isEncoderSupported: late, isDecoderSupported: late };
      expect(
        (await advanceUntil(clock, createPacketEncoder('a', { webCodecs: slow, openWasm: realWasm() }, 20))).engine,
      ).toBe('wasm');
      expect(
        (await advanceUntil(clock, createPacketDecoder({ webCodecs: slow, openWasm: realWasm() }, 20))).engine,
      ).toBe('wasm');
      await advanceBy(clock, 120); // the late answers arrive
      const made = { encoders: 0, decoders: 0 };
      const counting = {
        ...slow,
        createEncoder: (init: Parameters<typeof api.createEncoder>[0]) => {
          made.encoders += 1;
          return api.createEncoder(init);
        },
        createDecoder: (init: Parameters<typeof api.createDecoder>[0]) => {
          made.decoders += 1;
          return api.createDecoder(init);
        },
      };
      await advanceUntil(clock, createPacketEncoder('a', { webCodecs: counting, openWasm: realWasm() }, 20));
      await advanceUntil(clock, createPacketDecoder({ webCodecs: counting, openWasm: realWasm() }, 20));
      await advanceBy(clock, 120);
      expect(made).toEqual({ encoders: 0, decoders: 0 });
      expect(log.filter(line => line.endsWith('closed'))).toEqual([]);
    } finally {
      clock.restore();
    }
  });

  test('when neither works the open rejects, so the person is told the microphone could not start', async () => {
    const env: OpusEnvironment = {
      webCodecs: undefined,
      openWasm: async () => {
        throw new Error('no worker');
      },
    };
    await expect(createPacketEncoder('clean', env)).rejects.toThrow('no worker');
  });
});

describe('a WebCodecs that breaks', () => {
  test('one whose support check throws is passed over for the worker, encoder and decoder alike', async () => {
    const { api } = webCodecs({ size: 80 });
    const throwing = {
      ...api,
      isEncoderSupported: async () => {
        throw new Error('no');
      },
      isDecoderSupported: async () => {
        throw new Error('no');
      },
    };
    expect((await createPacketEncoder('a', { webCodecs: throwing, openWasm: realWasm() })).engine).toBe('wasm');
    expect((await createPacketDecoder({ webCodecs: throwing, openWasm: realWasm() })).engine).toBe('wasm');
  });

  test('an encode or a decode that throws rejects that call, and a close that throws is quiet', async () => {
    const { api } = webCodecs({ size: 80 });
    let armed = false;
    const breaking: NonNullable<OpusEnvironment['webCodecs']> = {
      ...api,
      createEncoder: init => {
        const real = api.createEncoder(init);
        return {
          ...real,
          encode: data => {
            if (armed) throw new Error('the encoder stopped');
            real.encode(data);
          },
          close: () => {
            throw new Error('already closed');
          },
        };
      },
      createDecoder: init => {
        const real = api.createDecoder(init);
        return {
          ...real,
          decode: data => {
            if (!armed) return real.decode(data);
            throw 'not an Error';
          },
          close: () => {
            throw new Error('already closed');
          },
        };
      },
    };
    const encoder = await createPacketEncoder('a', { webCodecs: breaking, openWasm: realWasm() });
    expect(encoder.engine).toBe('webcodecs');
    const decoder = await createPacketDecoder({ webCodecs: breaking, openWasm: realWasm() });
    expect(decoder.engine).toBe('webcodecs');
    armed = true;
    await expect(encoder.encode(new Int16Array(UNIT_SAMPLES))).rejects.toThrow('the encoder stopped');
    encoder.close();
    encoder.close();
    await expect(decoder.decode(new Uint8Array(80))).rejects.toThrow('the sound decoder failed');
    decoder.close();
    decoder.close();
  });
});
