import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type SampleCut, UNIT_SAMPLES, uplinkUnitBytesOf } from '../../../contract/index.ts';
import { createEchoReference, echoReference } from '../../../app/lib/stream/echo-reference.ts';
import { forgetVoiceOutput, reopenVoiceOutput, unlockVoiceOutput } from '../../../app/lib/stream/media-output.ts';
import { outputRig } from '../../support/app/output-env.ts';
import {
  browserMic,
  type MicEnvironment,
  type MicWorkletNode,
  type OpenEncoder,
  provideMicWorklet,
  voiceModeMic,
} from '../../../app/lib/stream/mic-source.ts';
import type { PausableReplyPlayer } from '../../../app/lib/stream/pausable-player.ts';
import { createBargeInDetector } from '../../../app/lib/voice-mode/barge-in.ts';
import { createBargeWiring } from '../../../app/lib/voice-mode/barge-wiring.ts';
import {
  type MicState,
  type MicUnit,
  type ReplyPlayer,
  openVoiceStream,
} from '../../../app/lib/stream/voice-stream.ts';
import { quietPage } from '../../support/app/mic-page.ts';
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
  for (let round = 0; round < 8; round += 1) await new Promise(resolve => setImmediate(resolve));
};
const peakOf = (unit: MicUnit): number => new Int16Array(unit.packet.buffer, unit.packet.byteOffset, 2)[1] ?? 0;

interface FakeTrack {
  readonly listeners: Map<string, (() => void)[]>;
  readyState: 'live' | 'ended';
  stopped: boolean;
  fire(type: 'mute' | 'unmute' | 'ended'): void;
}

/** Which reader the suites below run with: every microphone test runs once with each. */
type Reader = 'script' | 'worklet';
const READERS: readonly Reader[] = ['script', 'worklet'];
let READER: Reader = 'script';

interface Fake {
  readonly environment: MicEnvironment;
  /** The capture context's clock (seconds), and what the worklet posted through. */
  readonly audio: { time: number };
  /** The worklet reader: one block posted as it was captured, ending at `end`, arriving when the context's clock reads `now`. */
  post(block: Float32Array, end: number, now?: number): void;
  readonly logs: string[];
  /** The context's clock, set (seconds). */
  at(time: number): void;
  /** The ScriptProcessor's hook, when the call reads with one. */
  script(): ((event: unknown) => void) | null;
  /** The worklet's port, to call an old capture's handler by hand. */
  readonly port: {
    onmessage: ((event: { data: { samples: Float32Array; end: number } }) => void) | null;
    postMessage(message: unknown): void;
  };
  /** What the page told the worklet through its port (the blocks it has taken). */
  readonly sent: unknown[];
  /** The next `addModule` waits until the returned call is made (a slow load); later ones do not. */
  holdModule(): () => void;
  /** The capture context's state is set (`running`, `suspended`). */
  state(value: string): void;
  readonly modules: string[];
  /** The next `addModule` fails. */
  failModule(): void;
  readonly constraints: MediaStreamConstraints[];
  readonly trackStops: () => number;
  readonly closed: () => number;
  readonly gain: () => number;
  /** What the browser calls with each block of microphone samples. */
  process(block: Float32Array): void;
  readonly node: { onaudioprocess: ((event: unknown) => void) | null; disconnected: number };
  /** Every capture the browser handed out, newest last. */
  readonly tracks: FakeTrack[];
  readonly page: { visible: boolean; now: number };
  /** Page visibility changed (the page's `visibilitychange`). */
  show(visible: boolean): void;
  /** Time passes: the watchdog's timer runs once per 500 ms step. */
  advance(ms: number): void;
  /** The next `getUserMedia` fails with this. */
  failNext(cause: unknown): void;
  readonly sources: { connects: number; disconnects: number };
  readonly contextResumes: () => number;
  readonly watching: () => number;
}

function fake(sampleRate: number, reader: Reader = READER): Fake {
  const constraints: MediaStreamConstraints[] = [];
  const audio = { time: 0 };
  const logs: string[] = [];
  const modules: string[] = [];
  let moduleFails = false;
  const sent: unknown[] = [];
  let moduleGate: Promise<void> | undefined;
  const port: {
    onmessage: ((event: { data: { samples: Float32Array; end: number } }) => void) | null;
    postMessage(message: unknown): void;
  } = {
    onmessage: null,
    postMessage: message => void sent.push(message),
  };
  const tracks: FakeTrack[] = [];
  let stops = 0;
  let closes = 0;
  let resumes = 0;
  let failure: unknown;
  const gain = { value: 1 };
  const script = { onaudioprocess: null as ((event: unknown) => void) | null };
  /** In worklet mode the old `node.onaudioprocess` hook is an adapter that posts the block as a worklet would (ending at its playback time less its own length). */
  const adapter = (event: unknown): void => {
    const { inputBuffer, playbackTime } = event as {
      inputBuffer: { getChannelData(i: number): Float32Array };
      playbackTime?: number;
    };
    const block = inputBuffer.getChannelData(0);
    const end =
      playbackTime === undefined ? audio.time + block.length / sampleRate : playbackTime - block.length / sampleRate;
    audio.time = Math.max(audio.time, end);
    context.currentTime = audio.time;
    port.onmessage?.({ data: { samples: block, end } });
  };
  const node = {
    disconnected: 0,
    get onaudioprocess(): ((event: unknown) => void) | null {
      return reader === 'worklet' ? (port.onmessage === null ? null : adapter) : script.onaudioprocess;
    },
    set onaudioprocess(value: ((event: unknown) => void) | null) {
      script.onaudioprocess = value;
    },
  };
  const sources = { connects: 0, disconnects: 0 };
  const page = { visible: true, now: 0 };
  const visibility = new Set<() => void>();
  const timers = new Set<{ run: () => void; ms: number; at: number }>();
  const context = {
    sampleRate,
    currentTime: 0,
    state: 'running' as string,
    audioWorklet:
      reader === 'worklet'
        ? {
            addModule: async (url: string) => {
              const held = moduleGate;
              moduleGate = undefined;
              if (held !== undefined) await held;
              if (moduleFails) throw new Error('addModule failed');
              modules.push(url);
            },
          }
        : undefined,
    destination: {},
    resume: async () => {
      resumes += 1;
    },
    createMediaStreamSource: () => ({
      connect: () => {
        sources.connects += 1;
      },
      disconnect: () => {
        sources.disconnects += 1;
      },
    }),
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
        if (failure !== undefined) {
          const cause = failure;
          failure = undefined;
          throw cause;
        }
        const track: FakeTrack & {
          stop(): void;
          addEventListener(type: string, run: () => void): void;
          removeEventListener(type: string, run: () => void): void;
        } = {
          listeners: new Map(),
          readyState: 'live',
          stopped: false,
          stop() {
            stops += 1;
            this.stopped = true;
          },
          addEventListener(type, run) {
            this.listeners.set(type, [...(this.listeners.get(type) ?? []), run]);
          },
          removeEventListener(type, run) {
            this.listeners.set(
              type,
              (this.listeners.get(type) ?? []).filter(other => other !== run),
            );
          },
          fire(type) {
            if (type === 'ended') this.readyState = 'ended';
            for (const run of [...(this.listeners.get(type) ?? [])]) run();
          },
        };
        tracks.push(track);
        return { getTracks: () => [track] } as unknown as MediaStream;
      },
      createContext: () => context as unknown as AudioContext,
      log: line => void logs.push(line),
      ...(reader === 'worklet'
        ? {
            workletUrl: async () => 'mic-worklet.js',
            workletNode: () =>
              ({
                port,
                connect: () => undefined,
                disconnect: () => {
                  node.disconnected += 1;
                },
              }) as unknown as MicWorkletNode,
            chromium: () => true,
          }
        : {}),
      visible: () => page.visible,
      onVisibility: run => {
        visibility.add(run);
        return () => void visibility.delete(run);
      },
      now: () => page.now,
      repeat: (run, ms) => {
        const timer = { run, ms, at: page.now + ms };
        timers.add(timer);
        return () => void timers.delete(timer);
      },
    },
    constraints,
    trackStops: () => stops,
    closed: () => closes,
    gain: () => gain.value,
    process: block => {
      if (reader === 'worklet') {
        audio.time += block.length / sampleRate;
        context.currentTime = audio.time;
        port.onmessage?.({ data: { samples: block, end: audio.time } });
      } else node.onaudioprocess?.({ inputBuffer: { getChannelData: () => block } });
    },
    audio,
    post: (block, end, now = end) => {
      audio.time = Math.max(audio.time, now);
      context.currentTime = now;
      port.onmessage?.({ data: { samples: block, end } });
    },
    logs,
    at: time => {
      audio.time = time;
      context.currentTime = time;
    },
    script: () => script.onaudioprocess,
    port,
    sent,
    holdModule: () => {
      let open: () => void = () => undefined;
      moduleGate = new Promise<void>(resolve => {
        open = resolve;
      });
      return open;
    },
    state: value => {
      context.state = value;
    },
    modules,
    failModule: () => {
      moduleFails = true;
    },
    node,
    tracks,
    page,
    show: visible => {
      page.visible = visible;
      context.state = visible ? 'running' : 'suspended'; // a hidden page's audio context is not running
      for (const run of [...visibility]) run();
    },
    advance: ms => {
      const end = page.now + ms;
      while (page.now < end) {
        page.now = Math.min(end, page.now + 500);
        for (const timer of [...timers])
          if (timer.at <= page.now && timers.has(timer)) {
            timer.at += timer.ms;
            timer.run();
          }
      }
    },
    failNext: cause => {
      failure = cause;
    },
    sources,
    contextResumes: () => resumes,
    watching: () => timers.size + visibility.size,
  };
}

for (const reader of READERS)
  describe(`the browser microphone [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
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
          ...quietPage,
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
          ...quietPage,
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

for (const reader of READERS)
  describe(`the default environment is the page's own [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
    const real = {
      audioContext: (globalThis as { AudioContext?: unknown }).AudioContext,
      document: (globalThis as { document?: unknown }).document,
    };
    afterEach(() => {
      (globalThis as { AudioContext?: unknown }).AudioContext = real.audioContext;
      Reflect.deleteProperty(globalThis.navigator, 'mediaDevices');
      Reflect.deleteProperty(globalThis.navigator, 'permissions');
      (globalThis as { document?: unknown }).document = real.document;
    });

    test.each([
      ['granted', async () => ({ state: 'granted' }), 0],
      ['prompt', async () => ({ state: 'prompt' }), 1],
      [
        'not said by this browser',
        async () => {
          throw new TypeError('microphone is not a permission name here');
        },
        1,
      ],
    ] as const)(
      "the browser's permission is %s: the question is asked before the connection only where it may come",
      async (_name, query, asked) => {
        let opened = 0;
        const names: string[] = [];
        Object.defineProperty(globalThis.navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: async () => {
              opened += 1;
              return { getTracks: () => [] } as unknown as MediaStream;
            },
          },
        });
        Object.defineProperty(globalThis.navigator, 'permissions', {
          configurable: true,
          value: {
            query: async (wanted: { name: string }) => {
              names.push(wanted.name);
              return await query();
            },
          },
        });
        const mic = browserMic();
        await mic.ask?.();
        expect(names).toEqual(['microphone']);
        expect(opened).toBe(asked);
        mic.stop();
      },
    );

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
          return { connect: () => undefined, disconnect: () => undefined };
        }
        createScriptProcessor() {
          return { connect: () => undefined, disconnect: () => undefined, onaudioprocess: null };
        }
        createGain() {
          return { gain: { value: 1 }, connect: () => undefined };
        }
        async close() {}
      };
      const states: MicState[] = [];
      const listeners = new Set<() => void>();
      (globalThis as { document?: unknown }).document = {
        visibilityState: 'hidden',
        addEventListener: (_type: string, run: () => void) => void listeners.add(run),
        removeEventListener: (_type: string, run: () => void) => void listeners.delete(run),
      };
      const clock = installManualClock();
      const mic = browserMic(undefined, encoder);
      await mic.start(
        () => undefined,
        'clean',
        FAILED,
        state => void states.push(state),
      );
      // The page's own clock, timers and visibility: a hidden page with no samples is paused once the check has run.
      for (const run of [...listeners]) run();
      clock.advance(2_100);
      clock.restore();
      mic.stop();
      expect(listeners.size).toBe(0);
      expect(states).toEqual([{ paused: true }]);
      expect(opened).toEqual([16_000]);
      expect(wanted).toHaveLength(1);
    }, 10_000);
  });

for (const reader of READERS)
  describe(`muted audio never leaves the microphone (the real browserMic into the real stream) [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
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

for (const reader of READERS)
  describe(`the units are encoded here, in order, and a mute cannot be overtaken by the encoder [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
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

    test('HELD encoding: a unit captured before the reply sounded leaves unmarked, however late it is sent (review 3361 fix2, 2)', async () => {
      const f = fake(16_000);
      const frames: Uint8Array[] = [];
      let release!: () => void;
      const gate = new Promise<void>(resolve => (release = resolve));
      const held: OpenEncoder = async () => ({
        engine: 'wasm',
        encode: async samples => {
          if (samples.every(sample => sample === 0)) return Uint8Array.of(0, 0, 0, 0);
          await gate;
          return Uint8Array.of(9, 9, 9, 9);
        },
        close: () => undefined,
      });
      let remaining = 0;
      const told: (boolean | undefined)[] = [];
      const player: ReplyPlayer = {
        play: () => undefined,
        position: () => undefined,
        stop: () => undefined,
        remainingMs: () => remaining,
        close: () => undefined,
      };
      openVoiceStream(
        {
          socket: (_route: string, _params: unknown, listeners: PluginSocketListeners) => {
            setTimeout(() => listeners.onOpen?.(), 0);
            return {
              send: (frame: string | Uint8Array) => {
                if (typeof frame !== 'string') frames.push(frame);
              },
              close: () => undefined,
            } as PluginSocket;
          },
        },
        { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'fer-1', reply: 'machine' },
        browserMic(f.environment, held),
        {
          onSnapshot: () => undefined,
          onWords: () => undefined,
          onEnded: () => undefined,
          onMicFailed: () => undefined,
        },
        { muted: false, player, onMicUnit: (_samples, _local, heard) => void told.push(heard) },
      );
      await new Promise(resolve => setTimeout(resolve, 5)); // the socket opens and the microphone starts
      f.process(new Float32Array(1280).fill(0.5)); // "yes", two units, said BEFORE the reply: held in the encoder
      remaining = 2_000; // the reply starts sounding while they are still being encoded
      f.process(new Float32Array(1280).fill(0.5)); // two units said OVER the reply
      await flush();
      expect(frames).toHaveLength(0); // all four are still held
      release(); // the encoder catches up, and all four leave while the reply sounds
      await flush();
      expect(frames.map(frame => sentUnit(frame).heard === true)).toEqual([false, false, true, true]);
      // The page's own barge-in is told the same capture marks, never the player's state after the encode (review 3361 fix3, 1).
      expect(told).toEqual([false, false, true, true]);
    });

    test('HELD encoding: each unit leaves with the reply place of its CAPTURE, never the place when it is sent (3454 fix 1)', async () => {
      const f = fake(16_000);
      let release!: () => void;
      const gate = new Promise<void>(resolve => (release = resolve));
      const held: OpenEncoder = async () => ({
        engine: 'wasm',
        encode: async samples => {
          if (samples.every(sample => sample === 0)) return Uint8Array.of(0, 0, 0, 0);
          await gate;
          return Uint8Array.of(9, 9, 9, 9);
        },
        close: () => undefined,
      });
      let at: SampleCut | undefined = { id: 1, samples: 22_400 };
      let paused = false;
      const player: PausableReplyPlayer = {
        play: () => undefined,
        position: () => at,
        paused: () => paused,
        stop: () => undefined,
        remainingMs: () => 2_000,
        close: () => undefined,
      };
      const told: (SampleCut | undefined)[] = [];
      openVoiceStream(
        {
          socket: (_route: string, _params: unknown, listeners: PluginSocketListeners) => {
            setTimeout(() => listeners.onOpen?.(), 0);
            return { send: () => undefined, close: () => undefined } as PluginSocket;
          },
        },
        { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'fer-1', reply: 'machine' },
        browserMic(f.environment, held),
        {
          onSnapshot: () => undefined,
          onWords: () => undefined,
          onEnded: () => undefined,
          onMicFailed: () => undefined,
        },
        { muted: false, player, onMicUnit: (_samples, _local, _heard, _echo, _raw, place) => void told.push(place) },
      );
      await new Promise(resolve => setTimeout(resolve, 5));
      f.process(new Float32Array(1280).fill(0.5)); // two units heard while the ears are 1.4 s into the line
      at = { id: 1, samples: 35_200 }; // the reply moves on (2.2 s) while they wait for the encoder
      paused = true; // and is then paused
      f.process(new Float32Array(1280).fill(0.5)); // two units heard while it was paused: no place
      paused = false;
      release();
      await flush();
      expect(told).toEqual([{ id: 1, samples: 22_400 }, { id: 1, samples: 22_400 }, undefined, undefined]);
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

for (const reader of READERS)
  describe(`a microphone that is paused, not ended (V-11, B-3) [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
    const open = async (visible = true) => {
      const f = fake(16_000);
      f.page.visible = visible;
      const states: MicState[] = [];
      const units: MicUnit[] = [];
      const mic = browserMic(f.environment, encoder);
      await mic.start(
        unit => void units.push(unit),
        'clean',
        FAILED,
        state => void states.push(state),
      );
      return { f, mic, states, units };
    };
    const block = new Float32Array(2048).fill(0.25);

    test('the track going mute pauses it: the capture stays open and the units keep their cadence', async () => {
      const { f, states, units } = await open();
      f.tracks[0]?.fire('mute');
      expect(states).toEqual([{ paused: true }]);
      expect(f.trackStops()).toBe(0);
      f.process(block);
      await flush();
      expect(units).toHaveLength(3);
    });

    test('the track coming back unmuted, with the page visible, is the mic back', async () => {
      const { f, states } = await open();
      f.tracks[0]?.fire('mute');
      f.tracks[0]?.fire('mute');
      f.tracks[0]?.fire('unmute');
      expect(states).toEqual([{ paused: true }, { paused: false }]);
      // An unmute that was never a pause says nothing.
      f.tracks[0]?.fire('unmute');
      expect(states).toHaveLength(2);
    });

    test('an unmute while the page is hidden waits for the page', async () => {
      const { f, states } = await open();
      f.tracks[0]?.fire('mute');
      f.page.visible = false;
      f.tracks[0]?.fire('unmute');
      expect(states).toEqual([{ paused: true }]);
    });

    test('an ended track pauses it and, the page being visible, reopens it at once with no tap', async () => {
      const { f, states } = await open();
      f.tracks[0]?.fire('ended');
      await flush();
      expect(states).toEqual([{ paused: true }, { paused: false }]);
      expect(f.constraints).toHaveLength(2);
      expect(f.tracks[0]?.stopped).toBe(true);
      expect(f.contextResumes()).toBe(1);
      expect(f.sources.connects).toBe(2);
      expect(f.sources.disconnects).toBe(1);
      // The new capture is the one listened to now.
      f.tracks[1]?.fire('mute');
      expect(states.at(-1)).toEqual({ paused: true });
    });

    test('a hidden page that stops delivering samples pauses it after 1.5 s; one that keeps delivering does not', async () => {
      const { f, states } = await open();
      f.show(false);
      f.advance(1_000);
      f.process(block);
      f.advance(1_000);
      expect(states).toEqual([]);
      f.advance(1_000);
      expect(states).toEqual([{ paused: true }]);
      // Said once.
      f.advance(5_000);
      expect(states).toHaveLength(1);
    });

    test('a visible page that is quiet is not paused', async () => {
      const { f, states } = await open();
      f.advance(10_000);
      expect(states).toEqual([]);
    });

    test('the page coming back reopens the capture by itself and says the mic is back', async () => {
      const { f, states, units } = await open();
      f.show(false);
      f.advance(2_000);
      expect(states).toEqual([{ paused: true }]);
      f.show(false); // another change while hidden asks for nothing
      expect(f.constraints).toHaveLength(1);
      f.show(true);
      await flush();
      expect(f.constraints).toHaveLength(2);
      expect(states).toEqual([{ paused: true }, { paused: false }]);
      expect(f.tracks[0]?.stopped).toBe(true);
      // The first block after a reopen is silence (it may hold what was captured while away), then audio again.
      f.process(block);
      f.process(block);
      await flush();
      expect(units.length).toBeGreaterThan(0);
    });

    test('a page that comes back with the mic not paused asks for nothing', async () => {
      const { f } = await open();
      f.show(false);
      f.show(true);
      await flush();
      expect(f.constraints).toHaveLength(1);
    });

    test('a reopen that fails says why and stays paused; resume() tries again and succeeds', async () => {
      const { f, mic, states } = await open();
      f.tracks[0]?.fire('mute');
      f.page.visible = false;
      f.failNext(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
      f.show(true);
      await flush();
      expect(states.at(-1)).toEqual({
        paused: true,
        failure: 'The microphone is blocked. Allow it for this site, then tap Resume.',
      });
      f.failNext(new Error('busy'));
      await mic.resume();
      expect(states.at(-1)).toEqual({
        paused: true,
        failure: 'The microphone could not be reopened. Tap Resume to try again.',
      });
      await mic.resume();
      expect(states.at(-1)).toEqual({ paused: false });
    });

    test('two reopens at once make one request', async () => {
      const { f, mic } = await open();
      f.tracks[0]?.fire('mute');
      await Promise.all([mic.resume(), mic.resume()]);
      expect(f.constraints).toHaveLength(2);
    });

    test('stop while paused lets go of the page, the timers and the capture; a reopen that lands after it is released', async () => {
      const { f, mic } = await open();
      f.tracks[0]?.fire('mute');
      const pending = mic.resume();
      mic.stop();
      await pending;
      await flush();
      expect(f.tracks.every(track => track.stopped)).toBe(true);
      expect(f.watching()).toBe(0);
      await mic.resume(); // nothing is open: nothing to reopen
      expect(f.constraints).toHaveLength(2);
    });
  });

for (const reader of READERS)
  describe(`local only: the page hears the microphone, the machine is sent silence, and 600 ms is kept (V3) [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
    const heard = (units: MicUnit[]): number[] => units.map(unit => unit.local?.[0] ?? -1);
    /** One unit of a constant level, marked by its level so the order of a burst can be read back. */
    const block = (level: number): Float32Array => new Float32Array(UNIT_SAMPLES).fill(level);
    const rig = async () => {
      const f = fake(16_000);
      const units: MicUnit[] = [];
      const mic = browserMic(f.environment, encoder);
      await mic.start(unit => void units.push(unit), 'clean', FAILED);
      return { f, units, mic };
    };

    test('every unit carries the real sound in local and silence upstream: not one real sample or packet is sent', async () => {
      const { f, units, mic } = await rig();
      mic.setLocalOnly?.(true);
      for (let index = 1; index <= 5; index += 1) f.process(block(index / 10));
      await flush();
      expect(units).toHaveLength(5);
      for (const unit of units) {
        expect(unit.samples.every(sample => sample === 0)).toBe(true);
        expect(peakOf(unit)).toBe(0);
      }
      expect(heard(units)).toEqual([3_277, 6_554, 9_830, 13_107, 16_384]);
    });

    test('release sends the kept units, oldest first and only the last 15, then live audio follows', async () => {
      const { f, units, mic } = await rig();
      mic.setLocalOnly?.(true);
      for (let index = 1; index <= 20; index += 1) f.process(block(index / 100));
      await flush();
      const before = units.length;
      mic.release?.();
      f.process(block(0.5));
      await flush();
      const after = units.slice(before);
      expect(after).toHaveLength(16);
      // Units 6..20 (the last 15), in the order they were heard, each with its own real packet; then the live one.
      expect(after.slice(0, 15).map(unit => unit.samples[0])).toEqual(
        Array.from({ length: 15 }, (_, index) => Math.round(((index + 6) / 100) * 32768)),
      );
      expect(after.every(unit => !unit.samples.every(sample => sample === 0))).toBe(true);
      expect(after[15]?.samples[0]).toBe(16_384);
      expect(after.every(unit => unit.local === undefined)).toBe(true);
      // The kept units are the surplus, and say so; the live one, and everything sent while local only, is real time.
      expect(after.map(unit => unit.preRoll === true)).toEqual([...Array.from({ length: 15 }, () => true), false]);
      expect(units.slice(0, before).some(unit => unit.preRoll === true)).toBe(false);
    });

    test('without a release nothing kept ever leaves: leaving local only drops it', async () => {
      const { f, units, mic } = await rig();
      mic.setLocalOnly?.(true);
      for (let index = 0; index < 5; index += 1) f.process(block(0.4));
      await flush();
      mic.setLocalOnly?.(false);
      mic.release?.();
      f.process(block(0.2));
      await flush();
      expect(units).toHaveLength(6);
      expect(units.slice(0, 5).every(unit => peakOf(unit) === 0)).toBe(true);
      expect(units[5]?.samples[0]).toBe(6_554);
    });

    test('Mute drops what was kept: a release after it sends nothing of the muted time', async () => {
      const { f, units, mic } = await rig();
      mic.setLocalOnly?.(true);
      for (let index = 0; index < 5; index += 1) f.process(block(0.4));
      await flush();
      mic.setMuted(true);
      mic.release?.();
      f.process(block(0.4));
      await flush();
      // Five units heard before the Mute, one after: the release sent none of the five, and the muted one is plain silence.
      expect(units).toHaveLength(6);
      expect(units.every(unit => unit.samples.every(sample => sample === 0))).toBe(true);
      expect(units[5]?.local).toBeUndefined();
    });
  });

for (const reader of READERS)
  describe(`the page's echo canceller sits between the capture and the units [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
    /** A stand-in canceller: it halves the block and says which echo it expects, and logs when it was asked. */
    const rig = async (echoes: number[] = [7]) => {
      const f = fake(16_000);
      const units: MicUnit[] = [];
      const log: string[] = [];
      const asked: { block: Float32Array; playbackTime: number | undefined }[] = [];
      let call = 0;
      let drops = 0;
      const encoding = encoderOf({ encoded: 0 });
      const mic = browserMic(
        f.environment,
        linkClass =>
          encoding(linkClass).then(real => ({
            ...real,
            encode: async samples => {
              log.push('encode');
              return await real.encode(samples);
            },
          })),
        {
          cancel: (block, _context, playbackTime) => {
            log.push('cancel');
            asked.push({ block: Float32Array.from(block), playbackTime });
            const echo = echoes[Math.min(call, echoes.length - 1)] as number;
            call += 1;
            return { out: Float32Array.from(block, sample => sample / 2), echo };
          },
          drop: () => {
            drops += 1;
          },
        },
      );
      await mic.start(unit => void units.push(unit), 'clean', FAILED);
      log.length = 0; // the silence packet encoded at start
      return { f, units, mic, log, asked, drops: () => drops };
    };

    test('a microphone given no canceller (Settings, dictation) never cancels: what it hears is what it sends', async () => {
      const f = fake(16_000);
      const units: MicUnit[] = [];
      await browserMic(f.environment, encoder).start(unit => void units.push(unit), 'clean', FAILED);
      f.process(new Float32Array(1920).fill(0.5));
      await flush();
      expect(units.every(unit => unit.samples[0] === 16_384 && unit.echo === 0)).toBe(true);
    });

    test('the canceller is told at every break in the sound: the stream starts, Mute, Unmute, a reopen, the stream ends', async () => {
      const { f, mic, drops } = await rig();
      expect(drops()).toBe(1); // start
      mic.setMuted(true);
      mic.setMuted(false);
      expect(drops()).toBe(3);
      f.tracks[0]?.fire('ended');
      await flush();
      expect(drops()).toBe(4); // the reopen
      mic.stop();
      expect(drops()).toBe(5);
    });

    test('each unmuted block is cancelled before it is cut and encoded: the encoder and the units get the cancelled sound', async () => {
      const { f, units, log, asked } = await rig();
      f.node.onaudioprocess?.({
        inputBuffer: { getChannelData: () => new Float32Array(1920).fill(0.5) },
        playbackTime: 3.25,
      });
      await flush();
      expect(asked).toHaveLength(1);
      expect(asked[0]?.playbackTime).toBeCloseTo(3.25, 9);
      expect(asked[0]?.block).toHaveLength(1920);
      expect(log.slice(0, 4)).toEqual(['cancel', 'encode', 'encode', 'encode']);
      expect(units).toHaveLength(3);
      expect(units[0]?.samples[0]).toBe(8_192); // 0.5 halved, not 0.5
      expect(peakOf(units[0] as MicUnit)).toBe(8_192);
    });

    test('every unit says the echo expected in it: the most of the blocks that make it', async () => {
      const { f, units } = await rig([1, 5, 2]);
      const block = (): { inputBuffer: { getChannelData: () => Float32Array } } => ({
        inputBuffer: { getChannelData: () => new Float32Array(1000).fill(0.1) },
      });
      f.node.onaudioprocess?.(block()); // samples 0-999: unit 0 (0-639) is block 1's alone; 640-999 wait
      f.node.onaudioprocess?.(block()); // 1000-1999: unit 1 (640-1279) is blocks 1 and 2; unit 2 (1280-1919) block 2's
      f.node.onaudioprocess?.(block()); // 2000-2999: unit 3 (1920-2559) is blocks 2 and 3
      await flush();
      expect(units.map(unit => unit.echo)).toEqual([1, 5, 5, 5]);
    });

    test('a muted block is never cancelled and never encoded as sound; its units say no echo', async () => {
      const { f, units, mic, asked } = await rig();
      mic.setMuted(true);
      f.process(new Float32Array(1920).fill(0.5));
      await flush();
      expect(asked).toHaveLength(0);
      expect(units).toHaveLength(3);
      expect(units.every(unit => peakOf(unit) === 0 && unit.echo === undefined)).toBe(true);
      // The first block after Unmute may hold audio from while muted: it goes as zeros and is not cancelled either.
      mic.setMuted(false);
      f.process(new Float32Array(1920).fill(0.5));
      await flush();
      expect(asked).toHaveLength(0);
      f.process(new Float32Array(1920).fill(0.5));
      await flush();
      expect(asked).toHaveLength(1);
    });

    test("under the phone's own voice the cancelled sound is what the page hears, and the echo rides it, while zeros go upstream", async () => {
      const { f, units, mic } = await rig([3]);
      mic.setLocalOnly?.(true);
      f.process(new Float32Array(1920).fill(0.5));
      await flush();
      expect(units).toHaveLength(3);
      expect(units.every(unit => peakOf(unit) === 0)).toBe(true);
      expect(units[0]?.local?.[0]).toBe(8_192);
      expect(units[0]?.echo).toBe(3);
    });

    test("voice mode's microphone, and only it, is tied to the page's one played-sound timeline", () => {
      const real = echoReference.drop;
      let drops = 0;
      echoReference.drop = () => {
        drops += 1;
      };
      try {
        browserMic().stop();
        expect(drops).toBe(0);
        voiceModeMic().stop();
        expect(drops).toBe(1);
      } finally {
        echoReference.drop = real;
      }
    });

    test('the output is re-opened once the microphone is live, before the encoder, and again on every start', async () => {
      forgetVoiceOutput();
      const rig = outputRig();
      // The tap made the output first.
      unlockVoiceOutput(rig.environment);
      expect(rig.log.sources).toHaveLength(1);
      const order: string[] = [];
      const f = fake(16_000);
      const asking = f.environment.getUserMedia;
      f.environment.getUserMedia = async wanted => {
        const granted = await asking(wanted);
        order.push(`mic live (output opened ${rig.log.sources.length}x)`);
        return granted;
      };
      const slowEncoder: OpenEncoder = async linkClass => {
        order.push(`encoder (output opened ${rig.log.sources.length}x)`);
        return await encoder(linkClass);
      };
      try {
        const mic = browserMic(f.environment, slowEncoder, undefined, reopenVoiceOutput);
        await mic.start(() => undefined, 'clean', FAILED);
        // Mic live first, THEN the output re-opened (before the encoder is even made), never the other way round.
        expect(order).toEqual(['mic live (output opened 1x)', 'encoder (output opened 2x)']);
        mic.stop();
        await browserMic(f.environment, slowEncoder, undefined, reopenVoiceOutput).start(
          () => undefined,
          'clean',
          FAILED,
        );
        expect(rig.log.sources).toHaveLength(3);
      } finally {
        forgetVoiceOutput();
      }
    });

    test('a start stopped while the browser was still asking never re-opens the output', async () => {
      forgetVoiceOutput();
      const rig = outputRig();
      unlockVoiceOutput(rig.environment);
      const f = fake(16_000);
      try {
        const mic = browserMic(f.environment, encoder, undefined, reopenVoiceOutput);
        const starting = mic.start(() => undefined, 'clean', FAILED);
        mic.stop();
        await starting;
        expect(rig.log.sources).toHaveLength(1);
      } finally {
        forgetVoiceOutput();
      }
    });

    test("keeps the browser's own echo cancellation on", () => {
      const f = fake(16_000);
      void browserMic(f.environment, encoder).start(() => undefined, 'clean', FAILED);
      return flush().then(() => {
        expect(f.constraints[0]).toMatchObject({ audio: { echoCancellation: true } });
      });
    });
  });

for (const reader of READERS)
  describe(`voice mode: the real canceller behind the real microphone, at 48 kHz [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
    /** The page's output and a timeline of its own; the reply plays from output second 0. */
    const voiceMode = () => {
      const output = { currentTime: 0, state: 'running' };
      const reference = createEchoReference({ now: () => 0 });
      reference.bind(output);
      let seed = 7;
      const noise = (length: number, level: number): Float32Array =>
        Float32Array.from({ length }, () => {
          seed = (seed * 16_807) % 2_147_483_647;
          return level * ((seed / 2_147_483_647) * 2 - 1);
        });
      reference.note(noise(16_000, 0.3), 0);
      /** A 48 kHz microphone on the timeline; returns its units and the fake. */
      const open = async () => {
        const f = fake(48_000);
        const units: MicUnit[] = [];
        const mic = browserMic(f.environment, encoder, reference);
        await mic.start(unit => void units.push(unit), 'clean', FAILED);
        const hear = (level: number, playbackTime: number): void =>
          f.node.onaudioprocess?.({ inputBuffer: { getChannelData: () => noise(2048, level) }, playbackTime });
        return { f, units, mic, hear };
      };
      return { output, reference, open };
    };

    test('a new stream starts clean: nothing the last one held comes out of the next one', async () => {
      const { output, reference, open } = voiceMode();
      const first = await open();
      first.hear(0.2, 0.25);
      first.hear(0.2, 0.5);
      reference.cut(0.6);
      first.mic.stop();
      output.currentTime = 5;
      const second = await open();
      for (const at of [5.1, 5.2, 5.3]) second.hear(0, at);
      await flush();
      expect(second.units.length).toBeGreaterThan(0);
      expect(second.units.every(unit => peakOf(unit) === 0)).toBe(true);
    });

    test('Mute and Unmute: the first unmuted block carries nothing from before the mute', async () => {
      const { reference, open } = voiceMode();
      const { mic, units, hear } = await open();
      hear(0.2, 0.25);
      hear(0.2, 0.5);
      await flush();
      const before = units.length;
      mic.setMuted(true);
      hear(0.2, 0.6);
      reference.cut(0.6);
      mic.setMuted(false);
      hear(0, 0.7); // straddles the edge: zeros
      for (const at of [0.8, 0.9, 1.0]) hear(0, at);
      await flush();
      expect(units.slice(before).every(unit => peakOf(unit) === 0)).toBe(true);
    });

    test('once the reply is over, the microphone goes straight through again: every unit whole, none expecting echo', async () => {
      const { output, reference, open } = voiceMode();
      const { units, hear } = await open();
      const step = 2048 / 48_000;
      let at = 0.25;
      hear(0.2, at);
      reference.cut(0.3);
      // The capture goes on, block after block: quiet for a second and a half, then the person, long after the reply.
      for (; at < 2; at += step) {
        output.currentTime = at;
        hear(0, at);
      }
      await flush();
      const mark = units.length;
      for (let block = 0; block < 15; block += 1, at += step) {
        output.currentTime = at;
        hear(0.25, at);
      }
      await flush();
      const after = units.slice(mark + 1);
      expect(after.length).toBeGreaterThan(10);
      expect(after.every(unit => unit.echo === 0 && peakOf(unit) > 0)).toBe(true);
    });
  });

for (const reader of READERS)
  describe(`voice mode: talking over the reply pauses it as with no canceller, through the real microphone and wiring at 48 kHz [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
    const RATE = 16_000;
    /** Seeded xorshift in -1…1: the reply and the person never share a sequence. */
    const random = (seed: number): (() => number) => {
      let state = seed >>> 0 || 1;
      return () => {
        state ^= state << 13;
        state >>>= 0;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        return (state / 2 ** 32) * 2 - 1;
      };
    };
    /** Speech-like at `rate`: coloured noise under a syllable and a phrase rhythm. */
    const speechLike = (seconds: number, seed: number, level: number, rate: number): Float32Array => {
      const next = random(seed);
      const out = new Float32Array(Math.round(seconds * rate));
      let high = 0;
      let low = 0;
      for (let index = 0; index < out.length; index += 1) {
        high = 0.7 * high + 0.3 * next();
        low = 0.95 * low + 0.05 * next();
        const time = index / rate;
        out[index] =
          level *
          (0.55 + 0.45 * Math.sin(2 * Math.PI * 3.7 * time) * Math.sin(2 * Math.PI * 0.9 * time + 1)) *
          (high + 2 * low);
      }
      return out;
    };
    const reply = speechLike(4, 11, 0.3, RATE);
    const person = speechLike(1.2, 23, 0.2, 3 * RATE);

    interface Scene {
      /** The reply as played (16 kHz, from output second 0). */
      readonly reply: Float32Array;
      /** How long the microphone listens, seconds. */
      readonly seconds: number;
      /** The reply's echo in the microphone at 48 kHz sample `index`: its gain, and how late it is (seconds). */
      readonly path: (index: number) => { readonly gain: number; readonly late: number };
      /** When the person starts, seconds; `undefined` for echo alone. */
      readonly start?: number;
      readonly person?: Float32Array;
      /** Units before this second are fed unarmed (no reply being read yet): the detectors still learn the room from them. */
      readonly armFrom?: number;
    }
    const at48 = (signal: Float32Array, position: number): number => {
      const whole = Math.floor(position);
      if (whole < 0) return 0;
      return (signal[whole] ?? 0) + (position - whole) * ((signal[whole + 1] ?? 0) - (signal[whole] ?? 0));
    };

    /**
     * The scene fed in 2,048-sample callbacks at 48 kHz to a microphone with the page's canceller or without one; after each callback the
     * units it delivered go to the real barge wiring as voice mode sends them. Every pause (its unit and the CALLBACK that delivered it),
     * the units the plain detector fires on (the raw sound, no canceller), and every unit's samples.
     */
    const run = async (scene: Scene, cancel: boolean) => {
      const f = fake(48_000);
      const output = { currentTime: 0, state: 'running' };
      const reference = createEchoReference({ now: () => 0 });
      reference.bind(output);
      reference.note(scene.reply, 0);
      const units: MicUnit[] = [];
      const mic = cancel ? browserMic(f.environment, encoder, reference) : browserMic(f.environment, encoder);
      await mic.start(unit => void units.push(unit), 'clean', FAILED);
      const onset = Math.round((scene.start ?? Number.POSITIVE_INFINITY) * 3 * RATE);
      const voice = scene.person ?? person;
      const heard = Float32Array.from({ length: Math.round(scene.seconds * 3 * RATE) }, (_, index) => {
        const { gain, late } = scene.path(index);
        return (
          gain * at48(scene.reply, index / 3 - late * RATE) +
          (voice[index - onset] ?? 0) +
          0.001 * Math.sin(index * 0.37)
        );
      });
      const pauses: { unit: number; callback: number }[] = [];
      const plainFires: number[] = [];
      const plain = createBargeInDetector();
      let unit = 0;
      let callback = 0;
      const wiring = createBargeWiring({
        pause: () => void pauses.push({ unit, callback }),
        resume: () => undefined,
        stop: () => undefined,
        interruptWork: () => undefined,
      });
      for (let index = 0; index < 75; index += 1) {
        wiring.unit(new Int16Array(UNIT_SAMPLES), false, false);
        plain.push(new Int16Array(UNIT_SAMPLES), false);
      }
      for (; callback * 2048 + 2048 <= heard.length; callback += 1) {
        const from = callback * 2048;
        output.currentTime = from / (3 * RATE);
        const block = heard.slice(from, from + 2048);
        f.node.onaudioprocess?.({ inputBuffer: { getChannelData: () => block }, playbackTime: from / (3 * RATE) });
        await new Promise(resolve => setImmediate(resolve));
        for (; unit < units.length; unit += 1) {
          const { samples, echo, raw } = units[unit] as MicUnit;
          const armed = unit * 0.04 >= (scene.armFrom ?? 0);
          if (plain.push(raw ?? samples, armed)) plainFires.push(unit);
          wiring.unit(samples, armed, false, armed, echo, raw);
        }
      }
      mic.stop();
      return { pauses, plainFires, units };
    };
    /** The first pause at or after the person started (the scene's unit count). */
    const firstAfter = (pauses: readonly { unit: number; callback: number }[], start: number) =>
      pauses.find(pause => pause.unit * 0.04 >= start);
    const thirtyMs = (gain: number) => () => ({ gain, late: 0.03 });
    const clean = (start: number): Scene => ({ reply, seconds: 3, path: thirtyMs(0), start });

    for (const start of [0, 0.16, 0.24, 0.32]) {
      test(`a clean microphone (no echo reaches it), the person ${start * 1000} ms into the reply: the same samples, the same pause, the same callback`, async () => {
        const ours = await run(clean(start), true);
        const plain = await run(clean(start), false);
        expect(plain.pauses[0]).toBeDefined();
        // Delivered by the same capture callback, not one 42.7 ms later (the canceller held part of a block back).
        expect(ours.pauses[0]).toEqual(plain.pauses[0] as { unit: number; callback: number });
        expect(ours.units.map(unit => Array.from(unit.samples))).toEqual(
          plain.units.map(unit => Array.from(unit.samples)),
        );
        expect(ours.units.every(unit => unit.echo === 0 && unit.raw === undefined)).toBe(true);
      });
    }

    /** A steady reply that fades in (half level until 3 s, full by 4.5 s), like a reply whose loudness the room learned quiet. */
    const steady = Float32Array.from(speechLike(9, 31, 0.3, RATE), (sample, index) => {
      const time = index / RATE;
      return sample * (0.5 + 0.5 * Math.max(0, Math.min(1, (time - 3) / 1.5)));
    });
    /** A recorded reply held at 35% until 2.35 s and full by 3 s. */
    const faded = Float32Array.from(
      speechLike(9, 47, 0.3, RATE),
      (sample, index) => sample * Math.min(1, Math.max(0.35, index / RATE - 2)),
    );
    /** The scenes, each with and without the person: (name, scene). */
    const scenes: readonly [string, Scene][] = [
      [
        'the echo path moves from 30 to 70 ms at 6 s',
        { reply: steady, seconds: 8, path: index => ({ gain: 0.6, late: index < 6 * 3 * RATE ? 0.03 : 0.07 }) },
      ],
      ['a faded reply over a fixed 30 ms echo', { reply: faded, seconds: 8, path: thirtyMs(0.3) }],
      ['a loud fixed 30 ms echo', { reply: steady, seconds: 8, path: thirtyMs(0.6) }],
      ['a quiet echo in the first reply', { reply, seconds: 3, path: thirtyMs(0.1) }],
      ['a clean microphone', { reply, seconds: 3, path: thirtyMs(0) }],
    ];
    const starts = (scene: Scene): readonly number[] => (scene.seconds > 4 ? [6] : [0.2, 0.8]);
    /** Over a loud reply the person speaks up (2.5 times), as people do: loud enough that the plain microphone hears them too. */
    const louder = Float32Array.from(person, sample => 2.5 * sample);

    for (const [name, scene] of scenes) {
      test(`${name}, echo alone: it pauses only where the plain microphone's detector fires, and no more often than with no canceller`, async () => {
        const ours = await run(scene, true);
        const plain = await run(scene, false);
        for (const pause of ours.pauses) expect(ours.plainFires).toContain(pause.unit);
        expect(ours.pauses.length).toBeLessThanOrEqual(plain.pauses.length);
      });
      for (const start of starts(scene))
        test(`${name}, the person ${start * 1000} ms in: paused no later than with no canceller (the callback that delivers it)`, async () => {
          // A reply that starts 0.5 s before them, so an earlier pause of the echo's own is not still holding it.
          const talking = {
            ...scene,
            start,
            person: scene.seconds > 4 ? louder : person,
            armFrom: Math.max(0, start - 0.5),
          };
          const ours = await run(talking, true);
          const plain = await run(talking, false);
          const theirs = firstAfter(plain.pauses, start);
          expect(theirs).toBeDefined();
          const mine = firstAfter(ours.pauses, start);
          expect(mine).toBeDefined();
          expect((mine as { callback: number }).callback).toBeLessThanOrEqual(
            (theirs as { callback: number }).callback,
          );
        });
    }

    for (const start of [0.2, 0.4, 0.8, 1.2]) {
      test(`a quiet real echo in a session's first reply, the person ${start * 1000} ms in: paused as with no canceller`, async () => {
        const ours = await run({ reply, seconds: 3, path: thirtyMs(0.1), start }, true);
        const plain = await run({ reply, seconds: 3, path: thirtyMs(0.1), start }, false);
        expect(plain.pauses[0]).toBeDefined();
        expect(ours.pauses[0]).toBeDefined();
        expect(ours.pauses[0]?.unit as number).toBeLessThanOrEqual(plain.pauses[0]?.unit as number);
      });
    }
  });

for (const reader of READERS)
  describe(`the reply route is settled before the microphone captures (fix round 3) [${reader}]`, () => {
    beforeEach(() => {
      READER = reader;
    });
    test('a live hook that returns a promise holds the start: no encoder is opened and no unit is made until it resolves', async () => {
      const f = fake(16_000);
      const log = { encoded: 0 };
      let opened = 0;
      let settle!: () => void;
      const mic = browserMic(
        f.environment,
        async linkClass => {
          opened += 1;
          return encoderOf(log)(linkClass);
        },
        undefined,
        () => new Promise<void>(resolve => (settle = resolve)),
      );
      const started = mic.start(() => undefined, 'clean', FAILED);
      await flush();
      expect(opened).toBe(0); // waiting for the route
      settle();
      await started;
      expect(opened).toBe(1);
    });

    test('stopped while the route is settling: the tracks are released and nothing is built', async () => {
      const f = fake(16_000);
      let opened = 0;
      let settle!: () => void;
      const mic = browserMic(
        f.environment,
        async linkClass => {
          opened += 1;
          return encoderOf({ encoded: 0 })(linkClass);
        },
        undefined,
        () => new Promise<void>(resolve => (settle = resolve)),
      );
      const started = mic.start(() => undefined, 'clean', FAILED);
      await flush();
      mic.stop();
      settle();
      await started;
      expect(opened).toBe(0);
      expect(f.trackStops()).toBe(1);
    });

    test('Direct: a live hook that returns nothing adds no wait — the encoder opens in the same turn as before', async () => {
      const f = fake(16_000);
      let opened = 0;
      const mic = browserMic(
        f.environment,
        async linkClass => {
          opened += 1;
          return encoderOf({ encoded: 0 })(linkClass);
        },
        undefined,
        () => undefined,
      );
      const started = mic.start(() => undefined, 'clean', FAILED);
      // One microtask round after the capture is granted is all the encoder needs: nothing waits on the hook.
      for (let round = 0; round < 3; round += 1) await Promise.resolve();
      expect(opened).toBe(1);
      await started;
    });
  });

/**
 * THE WORKLET READER (Chrome and Edge): a block that arrives late is still whole, and is judged by when it was CAPTURED. Every number
 * of time is on the capture context's clock (seconds); a block of 2048 samples at 16 kHz is 0.128 s long and `end` is when it ended.
 */
describe('the worklet reader: a late block is judged by the audio time it was captured at', () => {
  const BLOCK_S = 2048 / 16_000;
  const level = (value: number): Float32Array => new Float32Array(2048).fill(value);
  const open = async (options: { heard?: boolean; echo?: Parameters<typeof browserMic>[2] } = {}) => {
    const f = fake(16_000, 'worklet');
    const units: MicUnit[] = [];
    const states: MicState[] = [];
    const mic = browserMic(f.environment, encoder, options.echo);
    if (options.heard !== undefined) mic.markHeard?.(() => options.heard === true);
    await mic.start(
      unit => void units.push(unit),
      'clean',
      FAILED,
      state => void states.push(state),
    );
    return { f, mic, units, states };
  };

  test('three blocks that come at once after a held page are all sound, in order, nothing twice', async () => {
    const { f, units } = await open();
    f.post(level(0.1), BLOCK_S, 1);
    f.post(level(0.2), 2 * BLOCK_S, 1);
    f.post(level(0.3), 3 * BLOCK_S, 1);
    await flush();
    expect(units).toHaveLength(9); // 6144 samples = 9 whole units, 384 wait
    // Each unit starts 640 samples after the one before: the first four begin in block 1, the next three in block 2, the last two in block 3.
    expect(units.map(unit => unit.samples[0])).toEqual([3_277, 3_277, 3_277, 3_277, 6_554, 6_554, 6_554, 9_830, 9_830]);
    for (const unit of units) expect(peakOf(unit)).toBeGreaterThan(0);
  });

  test('captured while muted, arriving after Unmute: zeros, the second and the third block too', async () => {
    const { f, mic, units } = await open();
    f.at(1);
    mic.setMuted(true);
    f.at(2);
    mic.setMuted(false);
    // Three blocks of the muted second, held on the page until now.
    f.post(level(0.5), 1.3, 2.05);
    f.post(level(0.5), 1.6, 2.05);
    f.post(level(0.5), 1.9, 2.05);
    await flush();
    expect(units.length).toBeGreaterThan(0);
    for (const unit of units) {
      expect(peakOf(unit)).toBe(0);
      expect(unit.samples.every(sample => sample === 0)).toBe(true);
    }
    // The person speaks after Unmute: that sound is sent.
    f.post(level(0.5), 2.6, 2.61);
    await flush();
    expect(peakOf(units.at(-1) as MicUnit)).toBeGreaterThan(0);
  });

  test('captured before Mute, arriving after it (and after Unmute): zeros', async () => {
    const { f, mic, units } = await open();
    f.at(1);
    mic.setMuted(true);
    f.post(level(0.5), 0.9, 1.1); // captured before the Mute, comes while muted
    f.at(2);
    mic.setMuted(false);
    f.post(level(0.5), 0.95, 2.2); // captured before the Mute, comes after Unmute
    await flush();
    expect(units.length).toBeGreaterThan(0);
    for (const unit of units) expect(peakOf(unit)).toBe(0);
  });

  test('local only: a block captured while the page spoke is never sent live, however late, and the real sound goes to the page', async () => {
    const { f, mic, units } = await open();
    f.at(1);
    mic.setLocalOnly?.(true);
    f.at(2);
    mic.setLocalOnly?.(false);
    f.post(level(0.4), 1.5, 2.2); // captured during local only, arrives after it ended
    await flush();
    expect(units.length).toBeGreaterThan(0);
    for (const unit of units) {
      expect(peakOf(unit)).toBe(0); // upstream: silence
      expect(unit.local).toBeDefined(); // the page's own detector hears the real sound
    }
    f.post(level(0.4), 2.8, 2.81); // after it: live again
    await flush();
    const live = units.at(-1) as MicUnit;
    expect(peakOf(live)).toBeGreaterThan(0);
    expect(live.local).toBeUndefined();
  });

  test('local only: a block captured before it, coming while it holds, is silence upstream too', async () => {
    const { f, mic, units } = await open();
    f.at(1);
    mic.setLocalOnly?.(true);
    f.post(level(0.4), 0.9, 1.1);
    await flush();
    for (const unit of units) expect(peakOf(unit)).toBe(0);
  });

  test('a late block is never marked heard; one on time is', async () => {
    const { f, units } = await open({ heard: true });
    f.post(level(0.2), 1, 1.02); // on time
    f.post(level(0.2), 2, 2.4); // 0.4 s late
    await flush();
    const half = Math.floor(units.length / 2);
    expect(units.slice(0, 3).every(unit => unit.heard === true)).toBe(true);
    expect(units.slice(-3).every(unit => unit.heard === false)).toBe(true);
    expect(half).toBeGreaterThan(0);
  });

  test("the echo canceller is given the block's own time (its end, and one block)", async () => {
    const asked: number[] = [];
    const echo = {
      cancel: (block: Float32Array, _context: unknown, playbackTime?: number) => {
        asked.push(playbackTime ?? Number.NaN);
        return { out: block, echo: 0 };
      },
      drop: () => undefined,
    } as unknown as Parameters<typeof browserMic>[2];
    const { f } = await open({ echo });
    f.post(level(0.2), 5, 5.5); // late: its time, not the time it arrived
    expect(asked[0]).toBeCloseTo(5 + BLOCK_S, 9);
  });

  test('a block older than 5 s is dropped and is a pause; the next fresh block ends the pause', async () => {
    const { f, units, states } = await open();
    f.post(level(0.2), 1, 7); // 6 s old
    await flush();
    expect(units).toHaveLength(0);
    expect(states.at(-1)).toEqual({ paused: true });
    f.post(level(0.2), 7.1, 7.12);
    await flush();
    expect(states.at(-1)).toEqual({ paused: false });
    expect(units.length).toBeGreaterThan(0);
  });

  test('stopped: a block of the old capture never reaches the new one', async () => {
    const f = fake(16_000, 'worklet');
    const units: MicUnit[] = [];
    const mic = browserMic(f.environment, encoder);
    await mic.start(() => undefined, 'clean', FAILED);
    const old = f.port.onmessage;
    mic.stop();
    await mic.start(unit => void units.push(unit), 'clean', FAILED);
    old?.({ data: { samples: level(0.3), end: f.audio.time } });
    await flush();
    expect(units).toHaveLength(0);
  });

  describe("which reader, and the fallback to today's", () => {
    const readerLine = (f: Fake): string => f.logs.find(line => line.startsWith('voice microphone reader:')) ?? '';

    test('Chrome with a worklet reads with it, and says so on the console', async () => {
      const { f } = await open();
      expect(f.modules).toEqual(['mic-worklet.js']);
      expect(f.script()).toBeNull();
      expect(readerLine(f)).toBe('voice microphone reader: worklet');
    });

    test("no audioWorklet in this browser: today's reader, with the reason", async () => {
      const f = fake(16_000, 'script');
      const mic = browserMic(
        {
          ...f.environment,
          workletUrl: async () => 'mic-worklet.js',
          workletNode: () => ({}) as never,
          chromium: () => true,
        },
        encoder,
      );
      await mic.start(() => undefined, 'clean', FAILED);
      expect(f.script()).not.toBeNull();
      expect(readerLine(f)).toBe('voice microphone reader: script (this browser has no audioWorklet)');
    });

    test("loading the worklet fails: today's reader, for the rest of the call", async () => {
      const f = fake(16_000, 'worklet');
      f.failModule();
      const units: MicUnit[] = [];
      await browserMic(f.environment, encoder).start(unit => void units.push(unit), 'clean', FAILED);
      expect(f.script()).not.toBeNull();
      expect(readerLine(f)).toBe('voice microphone reader: script (loading the worklet failed: addModule failed)');
      f.script()?.({ inputBuffer: { getChannelData: () => level(0.5) } });
      await flush();
      expect(units.length).toBeGreaterThan(0);
    });

    test("this page gives no worklet loader: today's reader, with the reason", async () => {
      const f = fake(16_000, 'worklet');
      await browserMic({ ...f.environment, workletUrl: undefined, chromium: () => true }, encoder).start(
        () => undefined,
        'clean',
        FAILED,
      );
      expect(f.script()).not.toBeNull();
      expect(readerLine(f)).toBe('voice microphone reader: script (this page has no worklet reader)');
    });

    test('a stop while the worklet is being loaded leaves nothing running and the capture let go', async () => {
      const f = fake(16_000, 'worklet');
      let open: () => void = () => undefined;
      const gate = new Promise<void>(resolve => {
        open = resolve;
      });
      const units: MicUnit[] = [];
      const mic = browserMic(
        {
          ...f.environment,
          workletUrl: async () => {
            await gate;
            return 'mic-worklet.js';
          },
        },
        encoder,
      );
      const starting = mic.start(unit => void units.push(unit), 'clean', FAILED);
      await flush();
      mic.stop();
      open();
      await starting;
      expect(f.script()).toBeNull();
      expect(readerLine(f)).toBe('');
      expect(f.trackStops()).toBeGreaterThan(0);
      expect(units).toHaveLength(0);
    });

    test.each([
      [
        'the switch says worklet',
        { getItem: (key: string) => (key === 'fy-voice-reader' ? 'worklet' : null) },
        true,
        true,
        '',
      ],
      [
        "a microphone that is not voice mode's (the talk test, dictation), though the switch says worklet",
        { getItem: (key: string) => (key === 'fy-voice-reader' ? 'worklet' : null) },
        false,
        false,
        "voice microphone reader: script (this microphone is not voice mode's)",
      ],
      [
        "the page's storage is refused: the browser's engine decides (not Chromium here)",
        {
          getItem: () => {
            throw new Error('storage is refused');
          },
        },
        false,
        true,
        "voice microphone reader: script (this browser's engine is not Chromium)",
      ],
    ] as const)(
      "the page's own environment, and %s: the loader the entry gave, under the policy, and the reader is logged",
      async (_name, storage, worklet, voice, scriptLine) => {
        const real = {
          audioContext: (globalThis as { AudioContext?: unknown }).AudioContext,
          workletNode: (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode,
          document: (globalThis as { document?: unknown }).document,
          storage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
        };
        const added: string[] = [];
        const nodes: { name: string; options: unknown }[] = [];
        const lines: string[] = [];
        Object.defineProperty(globalThis.navigator, 'mediaDevices', {
          configurable: true,
          value: { getUserMedia: async () => ({ getTracks: () => [] }) as unknown as MediaStream },
        });
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: storage,
        });
        (globalThis as { AudioContext?: unknown }).AudioContext = class {
          sampleRate = 16_000;
          currentTime = 0;
          state = 'running';
          destination = {};
          audioWorklet = { addModule: async (url: string) => void added.push(url) };
          createMediaStreamSource() {
            return { connect: () => undefined, disconnect: () => undefined };
          }
          createGain() {
            return { gain: { value: 1 }, connect: () => undefined };
          }
          /** Today's reader, which the refused-storage case ends up with. */
          createScriptProcessor() {
            return { onaudioprocess: null, connect: () => undefined, disconnect: () => undefined };
          }
          async close() {}
        };
        (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = class {
          port = { onmessage: null };
          constructor(_context: unknown, name: string, options: unknown) {
            nodes.push({ name, options });
          }
          connect() {}
          disconnect() {}
        };
        (globalThis as { document?: unknown }).document = {
          visibilityState: 'visible',
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        };
        provideMicWorklet(
          async () => '/assets/mic-worklet-abc123.js',
          line => void lines.push(line),
        );
        const mic = browserMic(undefined, encoder, undefined, undefined, voice);
        try {
          await mic.start(() => undefined, 'clean', FAILED);
          expect(added).toEqual(worklet ? ['/assets/mic-worklet-abc123.js'] : []);
          expect(nodes.map(node => node.name)).toEqual(worklet ? ['fy-mic'] : []);
          expect(lines).toEqual(worklet ? ['voice microphone reader: worklet'] : [scriptLine]);
        } finally {
          mic.stop();
          provideMicWorklet(undefined);
          (globalThis as { AudioContext?: unknown }).AudioContext = real.audioContext;
          (globalThis as { AudioWorkletNode?: unknown }).AudioWorkletNode = real.workletNode;
          (globalThis as { document?: unknown }).document = real.document;
          if (real.storage === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
          else Object.defineProperty(globalThis, 'localStorage', real.storage);
          Reflect.deleteProperty(globalThis.navigator, 'mediaDevices');
        }
      },
    );

    test("no block one second after the start, with the context running: today's reader takes over", async () => {
      const { f, units } = await open();
      f.advance(500);
      expect(f.script()).toBeNull();
      f.advance(1_000);
      expect(f.script()).not.toBeNull();
      expect(f.logs.at(-1)).toBe('voice microphone reader: script (no block came in the first second)');
      f.script()?.({ inputBuffer: { getChannelData: () => level(0.5) } });
      await flush();
      expect(units.length).toBeGreaterThan(0);
    });

    test('a block that did come keeps the worklet', async () => {
      const { f } = await open();
      f.process(level(0.1));
      f.advance(3_000);
      expect(f.script()).toBeNull();
    });

    test("an iPhone, desktop Safari and Firefox keep today's reader; the one-browser switch can force either", async () => {
      const f = fake(16_000, 'worklet');
      await browserMic({ ...f.environment, chromium: () => false }, encoder).start(() => undefined, 'clean', FAILED);
      expect(readerLine(f)).toBe("voice microphone reader: script (this browser's engine is not Chromium)");
      const g = fake(16_000, 'worklet');
      await browserMic({ ...g.environment, readerSwitch: () => 'script' }, encoder).start(
        () => undefined,
        'clean',
        FAILED,
      );
      expect(readerLine(g)).toContain('script');
      const h = fake(16_000, 'worklet');
      await browserMic({ ...h.environment, chromium: () => false, readerSwitch: () => 'worklet' }, encoder).start(
        () => undefined,
        'clean',
        FAILED,
      );
      expect(readerLine(h)).toBe('voice microphone reader: worklet');
    });
  });
});

/**
 * THE HARDENING ROUND (review of 4572): what local only, a slow load, a stop and a start, and a hung page may and may not do. Each case
 * was written against the code as it was before the cure; the notes say which reader it was red for.
 */
describe('local only: sound heard while the page spoke is never in a live unit', () => {
  const lvl = (value: number): Float32Array => new Float32Array(2048).fill(value);
  const SAMPLE = (level: number): number => Math.round(level * 32768);
  for (const reader of READERS)
    describe(`[${reader}]`, () => {
      const feed = (f: Fake, block: Float32Array, end: number): void => {
        f.at(end);
        if (reader === 'worklet') f.post(block, end, end);
        else f.process(block);
      };
      const open = async () => {
        const f = fake(16_000, reader);
        const units: MicUnit[] = [];
        const mic = browserMic(f.environment, encoder);
        await mic.start(unit => void units.push(unit), 'clean', FAILED);
        return { f, mic, units };
      };

      test('the remainder of a local block (8 ms) leaves with no live unit, whatever block completes it (red for both readers)', async () => {
        const { f, mic, units } = await open();
        f.at(1);
        mic.setLocalOnly?.(true);
        feed(f, lvl(0.5), 1.128); // 3 whole units; 128 samples stay in the queue
        await flush();
        f.at(1.2);
        mic.setLocalOnly?.(false); // ended on its own: nothing kept is ever sent
        feed(f, lvl(0.1), 1.4);
        await flush();
        const live = units.filter(unit => unit.local === undefined && unit.silent !== true);
        expect(live.length).toBeGreaterThan(0);
        // EVERY live unit, the first mixed one above all: no sample of the local level (0.5), only the live one (0.1).
        for (const unit of live) expect(Math.max(...unit.samples)).toBeLessThanOrEqual(SAMPLE(0.1));
      });

      test('a release 8 ms into a block: the rest of that block is the barge-in and goes out after the kept units, in order (red for the worklet)', async () => {
        const { f, mic, units } = await open();
        f.at(0);
        mic.setLocalOnly?.(true);
        feed(f, lvl(0.5), 0.128);
        feed(f, lvl(0.5), 0.256);
        feed(f, lvl(0.5), 0.384);
        await flush();
        f.at(0.392); // 8 ms into the block that ends at 0.512
        mic.release?.();
        feed(f, lvl(0.5), 0.512);
        feed(f, lvl(0.5), 0.64);
        await flush();
        const lastKept = units.map(unit => unit.preRoll === true).lastIndexOf(true);
        expect(lastKept).toBeGreaterThanOrEqual(0);
        const after = units.slice(lastKept + 1);
        expect(after.length).toBeGreaterThanOrEqual(5);
        for (const unit of after) expect(peakOf(unit)).toBeGreaterThan(0); // no hole of 128 ms
        expect(after.every(unit => unit.local === undefined)).toBe(true);
      });

      if (reader === 'worklet') {
        test('a release with two blocks of the last 600 ms still on their way: they follow the kept units, live, in order (red)', async () => {
          const { f, mic, units } = await open();
          f.at(0);
          mic.setLocalOnly?.(true);
          feed(f, lvl(0.5), 0.128);
          feed(f, lvl(0.5), 0.256);
          await flush();
          f.at(0.6);
          mic.release?.();
          f.post(lvl(0.4), 0.384, 0.62); // captured before the release, on its way until now
          f.post(lvl(0.4), 0.512, 0.64);
          await flush();
          const lastKept = units.map(unit => unit.preRoll === true).lastIndexOf(true);
          const after = units.slice(lastKept + 1);
          expect(after.length).toBeGreaterThanOrEqual(5);
          for (const unit of after) expect(peakOf(unit)).toBeGreaterThan(0);
        });

        test('a block from before the last 600 ms, arriving after the release, stays local: silence upstream', async () => {
          const { f, mic, units } = await open();
          f.at(0);
          mic.setLocalOnly?.(true);
          f.at(1.5);
          mic.release?.();
          f.post(lvl(0.4), 0.5, 1.52); // a second before the release: not part of it
          await flush();
          const fresh = units.filter(unit => unit.preRoll !== true);
          expect(fresh.length).toBeGreaterThan(0);
          for (const unit of fresh) expect(peakOf(unit)).toBe(0);
        });
      }
    });
});

describe('the worklet is loaded within a limit, and a stop and a start never touch each other', () => {
  const lvl = (value: number): Float32Array => new Float32Array(2048).fill(value);
  const states = (): { list: MicState[]; push: (state: MicState) => void } => {
    const list: MicState[] = [];
    return { list, push: state => void list.push(state) };
  };

  test("a load that never ends: after 2 s today's reader reads, and says why; a module that comes later is ignored (red)", async () => {
    const f = fake(16_000, 'worklet');
    const release = f.holdModule();
    const units: MicUnit[] = [];
    const mic = browserMic(f.environment, encoder);
    let started = false;
    void mic
      .start(unit => void units.push(unit), 'clean', FAILED)
      .then(() => {
        started = true;
      });
    await flush();
    expect(started).toBe(false);
    f.advance(2_500);
    await flush();
    expect(started).toBe(true);
    expect(f.logs).toContain('voice microphone reader: script (loading the worklet took more than 2 s)');
    f.script()?.({ inputBuffer: { getChannelData: () => lvl(0.3) } });
    await flush();
    expect(units.length).toBeGreaterThan(0);
    release();
    await flush();
    expect(f.logs.filter(line => line === 'voice microphone reader: worklet')).toHaveLength(0);
    expect(f.port.onmessage).toBeNull();
    mic.stop();
  });

  test('a track that ends while the module loads is seen: the call is paused and the microphone asked for again (red)', async () => {
    const f = fake(16_000, 'worklet');
    const release = f.holdModule();
    const seen = states();
    const mic = browserMic(f.environment, encoder);
    const starting = mic.start(() => undefined, 'clean', FAILED, seen.push);
    await flush();
    f.tracks[0]?.fire('ended');
    release();
    await starting;
    await flush();
    expect(seen.list).toContainEqual({ paused: true });
    expect(f.constraints.length).toBe(2);
    mic.stop();
  });

  test('a stop and a new start while the first load is held: the old one frees its own things only (red)', async () => {
    const f = fake(16_000, 'worklet');
    const release = f.holdModule();
    const units: MicUnit[] = [];
    const mic = browserMic(f.environment, encoder);
    const first = mic.start(() => undefined, 'clean', FAILED);
    await flush();
    mic.stop();
    await mic.start(unit => void units.push(unit), 'clean', FAILED);
    expect(f.trackStops()).toBe(1);
    expect(f.closed()).toBe(1);
    release();
    await first;
    await flush();
    expect(f.tracks[1]?.stopped).toBe(false); // the new call's own capture
    expect(f.trackStops()).toBe(1);
    expect(f.closed()).toBe(1); // the closed context is not closed again
    f.post(lvl(0.3), 0.128, 0.128);
    await flush();
    expect(units.length).toBeGreaterThan(0); // and it still delivers
    mic.stop();
  });

  test('a stale block, then the system mutes the track, then a fresh block: the call stays paused (red)', async () => {
    const f = fake(16_000, 'worklet');
    const seen = states();
    const mic = browserMic(f.environment, encoder);
    await mic.start(() => undefined, 'clean', FAILED, seen.push);
    f.post(lvl(0.2), 1, 7);
    await flush();
    expect(seen.list.at(-1)).toEqual({ paused: true });
    f.tracks[0]?.fire('mute');
    f.post(lvl(0.2), 7.1, 7.12);
    await flush();
    expect(seen.list.at(-1)).toEqual({ paused: true });
    mic.stop();
  });

  test("the echo canceller's time follows the context's own rate, 48 kHz included (red)", async () => {
    const asked: number[] = [];
    const echo = {
      cancel: (block: Float32Array, _context: unknown, playbackTime?: number) => {
        asked.push(playbackTime ?? Number.NaN);
        return { out: block, echo: 0 };
      },
      drop: () => undefined,
    } as unknown as Parameters<typeof browserMic>[2];
    const f = fake(48_000, 'worklet');
    const mic = browserMic(f.environment, encoder, echo);
    await mic.start(() => undefined, 'clean', FAILED);
    f.post(lvl(0.2), 5, 5.01);
    expect(asked[0]).toBeCloseTo(5 + 2048 / 48_000, 9);
    mic.stop();
  });

  test('a context that runs late is given up one second after it ran, not one second after the start (red)', async () => {
    const f = fake(16_000, 'worklet');
    f.state('suspended');
    const mic = browserMic(f.environment, encoder);
    await mic.start(() => undefined, 'clean', FAILED);
    f.advance(3_000);
    expect(f.logs.filter(line => line.includes('script'))).toHaveLength(0);
    f.state('running');
    f.advance(500);
    expect(f.logs.filter(line => line.includes('script'))).toHaveLength(0); // it has run for no time yet
    f.advance(1_500);
    expect(f.logs.filter(line => line.includes('no block came in the first second'))).toHaveLength(0 + 1);
    mic.stop();
  });
});

describe('a hung page and a held encoder have a limit, and the newest sound is what recovers', () => {
  const lvl = (value: number): Float32Array => new Float32Array(2048).fill(value);

  test('the page takes a block: the worklet is told how many it has taken (red)', async () => {
    const f = fake(16_000, 'worklet');
    const mic = browserMic(f.environment, encoder);
    await mic.start(() => undefined, 'clean', FAILED);
    f.post(lvl(0.1), 0.128, 0.128);
    f.post(lvl(0.1), 0.256, 0.256);
    f.post(lvl(0.1), 0.384, 0.384);
    expect(f.sent).toEqual([{ taken: 1 }, { taken: 2 }, { taken: 3 }]);
    mic.stop();
  });

  test('a hole between two blocks is not joined: the second block starts its own units (red)', async () => {
    const f = fake(16_000, 'worklet');
    const units: MicUnit[] = [];
    const mic = browserMic(f.environment, encoder);
    await mic.start(unit => void units.push(unit), 'clean', FAILED);
    f.post(lvl(0.1), 0.128, 0.128); // 3 units; 128 samples wait
    f.post(lvl(0.2), 2, 2.01); // a second and more later: the page was held, the worklet dropped what was between
    await flush();
    expect(units[3]?.samples[0]).toBe(Math.round(0.2 * 32768)); // not 0.1: the 128 old samples are gone
    mic.stop();
  });

  test('a held encoder: at most 125 units wait, the oldest are dropped, the newest are sent in order (red)', async () => {
    const f = fake(16_000, 'worklet');
    let held = false;
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      open = resolve;
    });
    const slow: OpenEncoder = async () => ({
      engine: 'wasm',
      encode: async samples => {
        if (held) await gate;
        const out = new Int16Array(2);
        out[0] = samples[0] ?? 0;
        out[1] = samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
        return new Uint8Array(out.buffer);
      },
      close: () => undefined,
    });
    const units: MicUnit[] = [];
    const mic = browserMic(f.environment, slow);
    await mic.start(unit => void units.push(unit), 'clean', FAILED);
    held = true;
    for (let block = 1; block <= 100; block += 1) f.post(lvl(block / 200), block * 0.128, block * 0.128); // 320 units
    open();
    for (let round = 0; round < 60; round += 1) await flush();
    expect(units.length).toBeLessThanOrEqual(125);
    expect(units.length).toBeGreaterThan(0);
    const firsts = units.map(unit => unit.samples[0] ?? 0);
    expect([...firsts].sort((a, b) => a - b)).toEqual(firsts); // order held
    expect(firsts.at(-1)).toBe(Math.round(0.5 * 32768)); // the newest block's sound is the last one sent
    mic.stop();
  });
});
