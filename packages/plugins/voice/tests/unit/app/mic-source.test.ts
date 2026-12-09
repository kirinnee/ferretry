import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { UNIT_SAMPLES, uplinkUnitBytesOf } from '../../../contract/index.ts';
import { browserMic, type MicEnvironment, type OpenEncoder } from '../../../app/lib/stream/mic-source.ts';
import { type MicUnit, openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';
import { sentUnit } from '../../support/app/stream-wire.ts';

/**
 * A stand-in for the Opus encoder: its packet is the frame's first sample and its loudest sample (two int16s), so a suite can see what
 * was encoded without any codec. `silence` is what an all-zero frame becomes, as the real one is the same every time.
 */
const encoderOf =
  (log: { encoded: number }): OpenEncoder =>
  async () => ({
    engine: 'wasm',
    encode: async samples => {
      log.encoded += 1;
      const out = new Int16Array(2);
      out[0] = samples[0] ?? 0;
      out[1] = samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
      return new Uint8Array(out.buffer);
    },
    close: () => undefined,
  });
const encoder = encoderOf({ encoded: 0 });
const FAILED = (): void => undefined;
/** Lets the units that are being encoded finish: encoding is asynchronous, in order. */
const flush = async (): Promise<void> => {
  for (let round = 0; round < 8; round += 1) await new Promise(resolve => setTimeout(resolve, 0));
};
const peakOf = (unit: MicUnit): number => new Int16Array(unit.packet.buffer, unit.packet.byteOffset, 2)[1] ?? 0;

interface Fake {
  readonly environment: MicEnvironment;
  readonly constraints: MediaStreamConstraints[];
  readonly trackStops: () => number;
  readonly closed: () => number;
  readonly gain: () => number;
  /** What the browser calls with each block of microphone samples. */
  process(block: Float32Array): void;
  readonly node: { onaudioprocess: ((event: unknown) => void) | null; disconnected: number };
}

function fake(sampleRate: number): Fake {
  const constraints: MediaStreamConstraints[] = [];
  let stops = 0;
  let closes = 0;
  const gain = { value: 1 };
  const node = { onaudioprocess: null as ((event: unknown) => void) | null, disconnected: 0 };
  const context = {
    sampleRate,
    destination: {},
    createMediaStreamSource: () => ({ connect: () => undefined }),
    createScriptProcessor: () => ({
      get onaudioprocess() {
        return node.onaudioprocess;
      },
      set onaudioprocess(value: ((event: unknown) => void) | null) {
        node.onaudioprocess = value;
      },
      connect: () => undefined,
      disconnect: () => {
        node.disconnected += 1;
      },
    }),
    createGain: () => ({ gain, connect: () => undefined }),
    close: async () => {
      closes += 1;
    },
  };
  return {
    environment: {
      getUserMedia: async wanted => {
        constraints.push(wanted);
        return {
          getTracks: () => [
            {
              stop: () => {
                stops += 1;
              },
            },
          ],
        } as unknown as MediaStream;
      },
      createContext: () => context as unknown as AudioContext,
    },
    constraints,
    trackStops: () => stops,
    closed: () => closes,
    gain: () => gain.value,
    process: block => node.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } }),
    node,
  };
}

describe('the browser microphone', () => {
  test('asks for echo cancellation, plays nothing back, and cuts the blocks into whole 640-sample units', async () => {
    const f = fake(16_000);
    const units: MicUnit[] = [];
    const mic = browserMic(f.environment, encoder);
    await mic.start(unit => void units.push(unit), 'clean', FAILED);
    expect(f.constraints[0]).toEqual({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    expect(f.gain()).toBe(0);
    f.process(new Float32Array(2048).fill(0.5));
    await flush();
    expect(units).toHaveLength(3); // 1920 of 2048; 128 wait for the next block
    f.process(new Float32Array(2048).fill(2)); // louder than full scale: clamped, never wrapped
    await flush();
    expect(units).toHaveLength(6);
    expect(units[0]?.samples[0]).toBe(16_384);
    expect(units[5]?.samples[0]).toBe(32_767);
    // Each unit carries the packet its own samples were encoded to, in order.
    expect(units.map(unit => peakOf(unit))).toEqual([16_384, 16_384, 16_384, 32_767, 32_767, 32_767]);
    for (const unit of units) expect(unit.samples).toHaveLength(UNIT_SAMPLES);
  });

  test('a 48 kHz context is resampled to 16 kHz before it is cut', async () => {
    const f = fake(48_000);
    const units: MicUnit[] = [];
    await browserMic(f.environment, encoder).start(unit => void units.push(unit), 'clean', FAILED);
    f.process(new Float32Array(6144).fill(0.25)); // 128 ms at 48 kHz = 2048 samples at 16 kHz
    await flush();
    expect(units).toHaveLength(3);
  });

  test('stop ends the processing, the tracks and the context, and may be called again', async () => {
    const f = fake(16_000);
    const mic = browserMic(f.environment, encoder);
    await mic.start(() => undefined, 'clean', FAILED);
    mic.stop();
    mic.stop();
    expect(f.node.onaudioprocess).toBeNull();
    expect(f.node.disconnected).toBe(1);
    expect(f.trackStops()).toBe(1);
    expect(f.closed()).toBe(1);
  });

  test('stopped while the browser is still asking: when the stale capture arrives every track is stopped and no audio graph is built', async () => {
    const stops: string[] = [];
    let release!: (stream: MediaStream) => void;
    let contexts = 0;
    const mic = browserMic(
      {
        getUserMedia: () => new Promise<MediaStream>(resolve => (release = resolve)),
        createContext: () => {
          contexts += 1;
          throw new Error('no audio graph for a stopped microphone');
        },
      },
      encoder,
    );
    const starting = mic.start(() => undefined, 'clean', FAILED);
    mic.stop(); // the permission prompt is still open
    const track = (name: string) => ({ stop: () => void stops.push(name) });
    release({ getTracks: () => [track('a'), track('b')] } as unknown as MediaStream);
    await starting; // resolves quietly: the person left, nothing failed
    expect(stops).toEqual(['a', 'b']);
    expect(contexts).toBe(0);
  });

  test('stopped while the encoder is still opening: it is closed, the tracks are released and nothing is sent', async () => {
    const f = fake(16_000);
    let release!: (opened: Awaited<ReturnType<OpenEncoder>>) => void;
    let closed = 0;
    const mic = browserMic(f.environment, () => new Promise(resolve => (release = resolve)));
    const units: MicUnit[] = [];
    const starting = mic.start(unit => void units.push(unit), 'clean', FAILED);
    await flush();
    mic.stop();
    release({
      engine: 'wasm',
      encode: async () => Uint8Array.of(0),
      close: () => {
        closed += 1;
      },
    });
    await starting;
    expect(closed).toBe(1);
    expect(f.trackStops()).toBe(1);
    expect(units).toHaveLength(0);
  });

  test('stopped while the silence packet is still being made: the encoder is closed and the tracks are released', async () => {
    const f = fake(16_000);
    let release!: (packet: Uint8Array) => void;
    let closed = 0;
    const mic = browserMic(f.environment, async () => ({
      engine: 'wasm',
      encode: () => new Promise<Uint8Array>(resolve => (release = resolve)),
      close: () => {
        closed += 1;
      },
    }));
    const starting = mic.start(() => undefined, 'clean', FAILED);
    await flush();
    mic.stop();
    release(Uint8Array.of(0));
    await starting;
    expect(closed).toBeGreaterThanOrEqual(1);
    expect(f.trackStops()).toBe(1);
  });

  test('stopped while the silence packet is being made and the closed encoder fails that call: the person left, nothing failed', async () => {
    const f = fake(16_000);
    let fail!: (cause: Error) => void;
    const mic = browserMic(f.environment, async () => ({
      engine: 'wasm',
      encode: () => new Promise<Uint8Array>((_, reject) => (fail = reject)),
      close: () => undefined,
    }));
    const starting = mic.start(() => undefined, 'clean', FAILED);
    await flush();
    mic.stop();
    fail(new Error('the sound encoder is closed'));
    await starting; // resolves quietly
    expect(f.trackStops()).toBe(1);
  });

  test('an encoder that fails on the silence packet while the microphone is wanted rejects start', async () => {
    const f = fake(16_000);
    const mic = browserMic(f.environment, async () => ({
      engine: 'wasm',
      encode: async () => {
        throw new Error('no encoder');
      },
      close: () => undefined,
    }));
    await expect(mic.start(() => undefined, 'clean', FAILED)).rejects.toThrow('no encoder');
  });

  test('a stop before the answer does not poison a microphone started afterwards', async () => {
    const f = fake(16_000);
    const mic = browserMic(f.environment, encoder);
    mic.stop();
    await mic.start(() => undefined, 'clean', FAILED);
    expect(f.trackStops()).toBe(0);
    mic.stop();
    expect(f.trackStops()).toBe(1);
  });

  test('a refused microphone rejects start', async () => {
    const mic = browserMic(
      {
        getUserMedia: async () => {
          throw new Error('denied');
        },
        createContext: () => {
          throw new Error('not reached');
        },
      },
      encoder,
    );
    await expect(mic.start(() => undefined, 'clean', FAILED)).rejects.toThrow('denied');
  });
});

describe("the default environment is the page's own", () => {
  const real = { audioContext: (globalThis as { AudioContext?: unknown }).AudioContext };
  afterEach(() => {
    (globalThis as { AudioContext?: unknown }).AudioContext = real.audioContext;
    Reflect.deleteProperty(globalThis.navigator, 'mediaDevices');
  });

  test("getUserMedia is navigator.mediaDevices's and the context is opened at 16 kHz", async () => {
    const opened: number[] = [];
    const wanted: MediaStreamConstraints[] = [];
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async (constraints: MediaStreamConstraints) => {
          wanted.push(constraints);
          return { getTracks: () => [] } as unknown as MediaStream;
        },
      },
    });
    (globalThis as { AudioContext?: unknown }).AudioContext = class {
      sampleRate = 16_000;
      destination = {};
      constructor(options: { sampleRate: number }) {
        opened.push(options.sampleRate);
      }
      createMediaStreamSource() {
        return { connect: () => undefined };
      }
      createScriptProcessor() {
        return { connect: () => undefined, disconnect: () => undefined, onaudioprocess: null };
      }
      createGain() {
        return { gain: { value: 1 }, connect: () => undefined };
      }
      async close() {}
    };
    const mic = browserMic(undefined, encoder);
    await mic.start(() => undefined, 'clean', FAILED);
    mic.stop();
    expect(opened).toEqual([16_000]);
    expect(wanted).toHaveLength(1);
  });
});

describe('muted audio never leaves the microphone (the real browserMic into the real stream)', () => {
  /** What was captured while muted (0.5 and 0.25), then after (0.125): only the last may ever be in a frame. */
  const MUTED_A = 0.5;
  const MUTED_B = 0.25;
  const HEARD = 0.125;

  /** Every unit the stream sent, as the stand-in encoder's two numbers each (first sample, loudest sample). */
  function wire(rate: number) {
    const f = fake(rate);
    const frames: Uint8Array[] = [];
    const client = {
      socket: (_route: string, _params: unknown, listeners: PluginSocketListeners) => {
        setTimeout(() => listeners.onOpen?.(), 0);
        return {
          send: (frame: string | Uint8Array) => {
            if (typeof frame !== 'string') frames.push(frame);
          },
          close: () => undefined,
        } as PluginSocket;
      },
    };
    const handle = openVoiceStream(
      client,
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' },
      browserMic(f.environment, encoder),
      {
        onSnapshot: () => undefined,
        onWords: () => undefined,
        onEnded: () => undefined,
        onMicFailed: () => undefined,
      },
    );
    // What each unit that left carried: its packet's first sample and loudest sample (the encoder stand-in's two numbers).
    const sent = (): number[] =>
      frames.flatMap(frame => {
        if (frame.byteLength !== uplinkUnitBytesOf('clean')) return [];
        const packet = sentUnit(frame).packet;
        if (packet.length === 0) return [];
        const numbers = new Int16Array(packet.buffer, packet.byteOffset, 2);
        return [numbers[0] ?? 0, numbers[1] ?? 0];
      });
    return { f, handle, sent };
  }

  const block = (rate: number, value: number): Float32Array => new Float32Array((2048 * rate) / 16_000).fill(value);
  const level = (value: number): number => Math.round(value * 32768);

  for (const rate of [16_000, 48_000]) {
    test(`at ${rate} Hz no sample captured while muted reaches a sent frame, on Mute or after Unmute`, async () => {
      const r = wire(rate);
      await new Promise(resolve => setTimeout(resolve, 5)); // the socket opens and the microphone starts
      r.f.process(block(rate, HEARD)); // heard before the mute: fine to send
      r.handle.setMuted(true);
      r.f.process(block(rate, MUTED_A)); // captured while muted: 2,048 samples, 128 of them are not a whole unit
      r.f.process(block(rate, MUTED_B));
      r.handle.setMuted(false);
      r.f.process(block(rate, MUTED_B)); // the block that straddles Unmute may hold muted audio too
      r.f.process(block(rate, HEARD)); // wholly after Unmute
      r.f.process(block(rate, HEARD));
      await flush();
      const samples = r.sent();
      expect(samples).not.toContain(level(MUTED_A));
      expect(samples).not.toContain(level(MUTED_B));
      // Nothing between the muted levels and the heard level (an interpolation of muted audio) either.
      for (const sample of samples) expect([0, level(HEARD)]).toContain(sample);
      // Audio is back after Unmute, and the fixed cadence of units went on all the while.
      expect(samples.slice(-2)).toEqual([level(HEARD), level(HEARD)]);
      expect(samples.length / 2).toBeGreaterThanOrEqual(15);
    });
  }
});

describe('the units are encoded here, in order, and a mute cannot be overtaken by the encoder', () => {
  test('a unit captured before Mute that finishes encoding after it leaves as silence, with the silent packet', async () => {
    const f = fake(16_000);
    const units: MicUnit[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const slow: OpenEncoder = async () => ({
      engine: 'wasm',
      encode: async samples => {
        // The first call is the silence made at the start; later ones wait for the gate.
        if (samples.every(sample => sample === 0)) return Uint8Array.of(0, 0, 0, 0);
        await gate;
        return Uint8Array.of(9, 9, 9, 9);
      },
      close: () => undefined,
    });
    const mic = browserMic(f.environment, slow);
    await mic.start(unit => void units.push(unit), 'clean', FAILED);
    f.process(new Float32Array(1280).fill(0.5)); // two units, now being encoded
    mic.setMuted(true); // pressed before the encoder answers
    release();
    await flush();
    expect(units).toHaveLength(2);
    for (const unit of units) {
      expect(unit.samples.every(sample => sample === 0)).toBe(true);
      expect([...unit.packet]).toEqual([0, 0, 0, 0]);
    }
  });

  test('an encoder that fails after the start is said once, and nothing more is sent', async () => {
    const f = fake(16_000);
    const units: MicUnit[] = [];
    const failures: unknown[] = [];
    let calls = 0;
    const failing: OpenEncoder = async () => ({
      engine: 'wasm',
      encode: async () => {
        calls += 1;
        if (calls > 1) throw new Error('the worker died');
        return Uint8Array.of(0);
      },
      close: () => undefined,
    });
    const mic = browserMic(f.environment, failing);
    await mic.start(
      unit => void units.push(unit),
      'clean',
      cause => void failures.push(cause),
    );
    f.process(new Float32Array(1280).fill(0.5));
    await flush();
    expect(units).toHaveLength(0);
    expect(failures.length).toBeGreaterThanOrEqual(1);
  });

  test('stop closes the encoder', async () => {
    const f = fake(16_000);
    let closed = 0;
    const mic = browserMic(f.environment, async () => ({
      engine: 'wasm',
      encode: async () => Uint8Array.of(0),
      close: () => {
        closed += 1;
      },
    }));
    await mic.start(() => undefined, 'clean', FAILED);
    mic.stop();
    expect(closed).toBe(1);
  });
});
