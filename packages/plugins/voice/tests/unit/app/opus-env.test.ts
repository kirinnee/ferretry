import { afterEach, describe, expect, test } from 'bun:test';
import { UNIT_SAMPLES } from '../../../contract/index.ts';
import {
  browserOpusEnvironment,
  decoderConfig,
  encoderConfig,
  provideOpusWorker,
} from '../../../app/lib/stream/opus-env.ts';

/** The browser's pieces, stood in by plain objects: what the environment hands the codec is the part under test. */
const scope = globalThis as unknown as Record<string, unknown>;
const NAMES = ['AudioEncoder', 'AudioDecoder', 'AudioData', 'EncodedAudioChunk', 'Worker'] as const;
const saved = new Map<string, unknown>(NAMES.map(name => [name, scope[name]]));
afterEach(() => {
  for (const name of NAMES) scope[name] = saved.get(name);
  provideOpusWorker(undefined);
});

describe('the configuration of a class', () => {
  test('constant bitrate, 40 ms frames, no DTX, at the class bitrate; the decoder is Opus at the stream rate', () => {
    expect(encoderConfig('clean')).toMatchObject({
      codec: 'opus',
      bitrate: 32_000,
      bitrateMode: 'constant',
      opus: { frameDuration: 40_000, usedtx: false },
    });
    expect(encoderConfig('a')).toMatchObject({ bitrate: 16_000 });
    expect(decoderConfig()).toEqual({ codec: 'opus', sampleRate: 16_000, numberOfChannels: 1 });
  });
});

describe('the browser environment', () => {
  test('a browser with no WebCodecs has none, and only the worker', () => {
    for (const name of NAMES) scope[name] = undefined;
    expect(browserOpusEnvironment().webCodecs).toBeUndefined();
  });

  test('WebCodecs is the browser’s own: support is asked of it, the codec is built from it, a frame and a chunk are its objects', async () => {
    const made: string[] = [];
    class Encoder {
      static async isConfigSupported(config: object) {
        made.push(`enc? ${(config as { codec: string }).codec}`);
        return { supported: true };
      }
      constructor(readonly init: object) {
        made.push('encoder');
      }
    }
    class Decoder {
      static async isConfigSupported() {
        return { supported: false };
      }
      constructor(readonly init: object) {
        made.push('decoder');
      }
    }
    class Data {
      constructor(readonly init: Record<string, unknown>) {}
    }
    class Chunk {
      constructor(readonly init: Record<string, unknown>) {}
    }
    Object.assign(scope, { AudioEncoder: Encoder, AudioDecoder: Decoder, AudioData: Data, EncodedAudioChunk: Chunk });
    const api = browserOpusEnvironment().webCodecs;
    if (api === undefined) throw new Error('the browser has WebCodecs');
    expect(await api.isEncoderSupported({ codec: 'opus' })).toBe(true);
    expect(await api.isDecoderSupported({})).toBe(false);
    api.createEncoder({ output: () => undefined, error: () => undefined });
    api.createDecoder({ output: () => undefined, error: () => undefined });
    expect(made).toEqual(['enc? opus', 'encoder', 'decoder']);
    const samples = new Int16Array(UNIT_SAMPLES);
    expect((api.audioData(samples, 80_000) as Data).init).toMatchObject({
      format: 's16',
      sampleRate: 16_000,
      numberOfFrames: UNIT_SAMPLES,
      numberOfChannels: 1,
      timestamp: 80_000,
    });
    const packet = new Uint8Array(3);
    expect((api.chunk(packet, 40_000) as Chunk).init).toMatchObject({
      type: 'key',
      timestamp: 40_000,
      duration: 40_000,
    });
  });
});

/** A worker that answers like `app/worker/opus-worker.ts`: open and encode and decode, in the order asked. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  readonly sent: Record<string, unknown>[] = [];
  mode: 'ok' | 'fail' | 'empty' | 'silent' = 'ok';
  constructor(
    readonly url: string,
    readonly options: unknown,
  ) {
    FakeWorker.all.push(this);
  }
  postMessage(message: Record<string, unknown>): void {
    this.sent.push(message);
    if (this.mode === 'silent') return;
    const id = message.id as number;
    queueMicrotask(() => {
      if (this.mode === 'fail') this.onmessage?.({ data: { id, ok: false } });
      else if (this.mode === 'empty') this.onmessage?.({ data: { id, ok: true } });
      else if (message.kind === 'encode') this.onmessage?.({ data: { id, ok: true, packet: Uint8Array.of(7, 7) } });
      else if (message.kind === 'decode') this.onmessage?.({ data: { id, ok: true, samples: new Int16Array(3) } });
      else this.onmessage?.({ data: { id, ok: true } });
    });
  }
  terminate(): void {
    this.terminated = true;
  }
}

describe('the WebAssembly worker', () => {
  test('a build that gave no worker says so', async () => {
    for (const name of NAMES) scope[name] = undefined;
    await expect(browserOpusEnvironment().openWasm('clean')).rejects.toThrow('no sound worker');
  });

  test('it is a module worker, opened for the class, that encodes and decodes in order and is ended by close', async () => {
    FakeWorker.all = [];
    scope.Worker = FakeWorker;
    provideOpusWorker(async () => '/assets/opus-worker-abc123.js');
    const wasm = await browserOpusEnvironment().openWasm('a');
    const worker = FakeWorker.all[0] as FakeWorker;
    expect(worker.options).toMatchObject({ type: 'module', name: 'fy-opus' });
    expect(String(worker.url)).toContain('/assets/opus-worker-abc123.js');
    expect(worker.sent[0]).toMatchObject({ kind: 'open', class: 'a' });
    expect(await wasm.encode(new Int16Array(UNIT_SAMPLES))).toEqual(Uint8Array.of(7, 7));
    expect(await wasm.decode(Uint8Array.of(1))).toHaveLength(3);
    wasm.close();
    expect(worker.terminated).toBe(true);
  });

  test('a worker that answers "not ok", or answers without the packet or the samples, fails that call and no other', async () => {
    FakeWorker.all = [];
    scope.Worker = FakeWorker;
    provideOpusWorker(async () => '/assets/opus-worker-abc123.js');
    const wasm = await browserOpusEnvironment().openWasm('clean');
    const worker = FakeWorker.all[0] as FakeWorker;
    worker.mode = 'fail';
    await expect(wasm.encode(new Int16Array(UNIT_SAMPLES))).rejects.toThrow('the sound codec failed');
    worker.mode = 'empty';
    await expect(wasm.encode(new Int16Array(UNIT_SAMPLES))).rejects.toThrow('made no packet');
    await expect(wasm.decode(Uint8Array.of(1))).rejects.toThrow('made no samples');
    worker.mode = 'ok';
    expect(await wasm.encode(new Int16Array(UNIT_SAMPLES))).toHaveLength(2);
  });

  test('a worker that stops fails every call waiting on it; closing does the same', async () => {
    FakeWorker.all = [];
    scope.Worker = FakeWorker;
    provideOpusWorker(async () => '/assets/opus-worker-abc123.js');
    const wasm = await browserOpusEnvironment().openWasm('clean');
    const worker = FakeWorker.all[0] as FakeWorker;
    worker.mode = 'silent';
    const waiting = wasm.encode(new Int16Array(UNIT_SAMPLES));
    worker.onerror?.();
    await expect(waiting).rejects.toThrow('worker stopped');
    const closing = wasm.decode(Uint8Array.of(1));
    wasm.close();
    await expect(closing).rejects.toThrow('was closed');
  });
});
