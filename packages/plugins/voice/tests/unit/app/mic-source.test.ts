import { afterEach, describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { UNIT_SAMPLES, UPLINK_UNIT_BYTES, decodeUplinkUnit } from '../../../contract/index.ts';
import { browserMic, type MicEnvironment } from '../../../app/lib/stream/mic-source.ts';
import { openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';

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
    const units: Int16Array[] = [];
    const mic = browserMic(f.environment);
    await mic.start(pcm => void units.push(pcm));
    expect(f.constraints[0]).toEqual({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    expect(f.gain()).toBe(0);
    f.process(new Float32Array(2048).fill(0.5));
    expect(units).toHaveLength(3); // 1920 of 2048; 128 wait for the next block
    f.process(new Float32Array(2048).fill(2)); // louder than full scale: clamped, never wrapped
    expect(units).toHaveLength(6);
    expect(units[0]?.[0]).toBe(16_384);
    expect(units[5]?.[0]).toBe(32_767);
    for (const unit of units) expect(unit).toHaveLength(UNIT_SAMPLES);
  });

  test('a 48 kHz context is resampled to 16 kHz before it is cut', async () => {
    const f = fake(48_000);
    const units: Int16Array[] = [];
    await browserMic(f.environment).start(pcm => void units.push(pcm));
    f.process(new Float32Array(6144).fill(0.25)); // 128 ms at 48 kHz = 2048 samples at 16 kHz
    expect(units).toHaveLength(3);
  });

  test('stop ends the processing, the tracks and the context, and may be called again', async () => {
    const f = fake(16_000);
    const mic = browserMic(f.environment);
    await mic.start(() => undefined);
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
    const mic = browserMic({
      getUserMedia: () => new Promise<MediaStream>(resolve => (release = resolve)),
      createContext: () => {
        contexts += 1;
        throw new Error('no audio graph for a stopped microphone');
      },
    });
    const starting = mic.start(() => undefined);
    mic.stop(); // the permission prompt is still open
    const track = (name: string) => ({ stop: () => void stops.push(name) });
    release({ getTracks: () => [track('a'), track('b')] } as unknown as MediaStream);
    await starting; // resolves quietly: the person left, nothing failed
    expect(stops).toEqual(['a', 'b']);
    expect(contexts).toBe(0);
  });

  test('a stop before the answer does not poison a microphone started afterwards', async () => {
    const f = fake(16_000);
    const mic = browserMic(f.environment);
    mic.stop();
    await mic.start(() => undefined);
    expect(f.trackStops()).toBe(0);
    mic.stop();
    expect(f.trackStops()).toBe(1);
  });

  test('a refused microphone rejects start', async () => {
    const mic = browserMic({
      getUserMedia: async () => {
        throw new Error('denied');
      },
      createContext: () => {
        throw new Error('not reached');
      },
    });
    await expect(mic.start(() => undefined)).rejects.toThrow('denied');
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
    const mic = browserMic();
    await mic.start(() => undefined);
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

  /** Every sample of every unit the stream sent. */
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
    const handle = openVoiceStream(client, { t: 'start', v: 1, purpose: 'test' }, browserMic(f.environment), {
      onSnapshot: () => undefined,
      onWords: () => undefined,
      onEnded: () => undefined,
      onMicFailed: () => undefined,
    });
    const sent = (): number[] =>
      frames.flatMap(frame => (frame.byteLength === UPLINK_UNIT_BYTES ? [...decodeUplinkUnit(frame).pcm] : []));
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
      const samples = r.sent();
      expect(samples).not.toContain(level(MUTED_A));
      expect(samples).not.toContain(level(MUTED_B));
      // Nothing between the muted levels and the heard level (an interpolation of muted audio) either.
      for (const sample of samples) expect([0, level(HEARD)]).toContain(sample);
      // Audio is back after Unmute, and the fixed cadence of units went on all the while.
      expect(samples.slice(-640)).toEqual(new Array(640).fill(level(HEARD)));
      expect(samples.length / 640).toBeGreaterThanOrEqual(15);
    });
  }
});
