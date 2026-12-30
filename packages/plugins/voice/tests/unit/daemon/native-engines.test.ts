import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { ReplyVoiceViewSchema, VoiceEngineError, VoiceEngineViewSchema } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { TestWait } from '../../../daemon/lib/room/room-keeper.ts';
import type { EnginePathsPort, ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES, type SpeechCall } from '../../../daemon/lib/engine/protocol.ts';
import {
  NATIVE_ADDON_ROLE,
  NATIVE_MAX_THREADS,
  NATIVE_TARGETS,
  NATIVE_VERSION,
  type NativeParts,
  type NativeTarget,
  nativeTargetFor,
  nativeThreads,
} from '../../../daemon/lib/native/catalog.ts';
import { REPLY_FILES, REPLY_NATIVE_MODEL, REPLY_ROLES, type ReplyFile } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { ReplyPace } from '../../../daemon/lib/reply/pace.ts';
import type { ReplyCall } from '../../../daemon/lib/reply/protocol.ts';
import { ChildStopped, startedOr } from '../../../daemon/lib/native/stopped.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * The native engine's install and load, for both engines, against fakes: the files are tiny, the threads are scripted, and
 * the HTTP server hands each URL its own bytes. What is proved is the DECISIONS (which files are fetched and when, which
 * engine runs, what is refused and what is kept), not sherpa-onnx: `tests/realworld/` proves that with the real library.
 */

const body = (text: string) => new TextEncoder().encode(text);
const pin = (role: string, text: string, host = 'huggingface.co'): EngineFile & { readonly text: string } => ({
  role,
  label: role,
  // The text is part of the address: the reply voice and the speech engine each have a `tokens`, and they are not one file.
  url: `https://${host}/x/${role}/${createHash('sha256').update(text).digest('hex').slice(0, 8)}`,
  bytes: body(text).byteLength,
  sha256: createHash('sha256').update(body(text)).digest('hex'),
  text,
});

const TARGET: NativeTarget = {
  key: 'test-x64',
  files: [
    pin(NATIVE_ADDON_ROLE, 'the addon', 'cdn.jsdelivr.net'),
    pin('libsherpa-onnx-c-api.so', 'the c api', 'cdn.jsdelivr.net'),
    pin('libonnxruntime.so', 'the runtime', 'cdn.jsdelivr.net'),
  ],
};
const bodies = new Map<string, string>();
const served = (file: EngineFile & { readonly text?: string }): EngineFile => {
  bodies.set(file.url, (file as { text: string }).text);
  return file;
};
for (const file of TARGET.files) served(file);

const REPLY_CATALOG: readonly ReplyFile[] = REPLY_ROLES.map(role => served(pin(role, `reply ${role}`)) as ReplyFile);
const REPLY_FP32 = served({ ...pin('model-fp32', 'reply fp32'), role: 'model-fp32' }) as ReplyFile;
const SPEECH_CATALOG: readonly EngineFile[] = LOAD_ROLES.map(role => served(pin(role, `speech ${role}`)));

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>();
  /** Another program writes a file in place. */
  replaceOnDisk(role: string, bytes: Uint8Array) {
    this.held.set(role, bytes);
  }
  free: number | undefined = undefined;
  pathOf(file: { role: string }) {
    return `/state/voice/models/test/${file.role}`;
  }
  async freeBytes() {
    return this.free;
  }
  async size(file: { role: string }) {
    return this.held.get(file.role)?.byteLength;
  }
  async verify(wanted: readonly EngineFile[]) {
    return verifyHeld(this.held, wanted);
  }
  async put(file: EngineFile, chunks: AsyncIterable<Uint8Array>) {
    await putHeld(this.held, file, chunks);
  }
  async remove(file: { role: string }) {
    this.held.delete(file.role);
  }
  has(role: string): boolean {
    return this.held.has(role);
  }
}

/** What a scripted thread does when asked to probe or to load natively. */
interface Script {
  probeFails?: boolean;
  nativeLoadFails?: boolean;
  nativeSpeakFails?: boolean;
  /** A native load fails for a reason that is not the library's: the voice host opened no thread, the disk would not read. */
  nativeLoadBreaks?: boolean;
  /** What a load of the slower engine is refused with. */
  wasmLoadError?: string;
  releaseFails?: boolean;
  /** How many probes, and how many native loads, the voice host stops under (ended, crashed, ran out of memory) before one answers. */
  probeStops?: number;
  loadStops?: number;
  /** What each native load waits for, in turn: one that rejects is that load failing late. */
  loadGates?: Promise<void>[];
  /** Called at each probe and each native load, before it answers. */
  onNative?: (kind: 'probe' | 'load') => void;
}

/** The voice host stops under a call, as its client says it. */
const stopUnder = (script: Script, kind: 'probe' | 'load'): void => {
  script.onNative?.(kind);
  const key = kind === 'probe' ? 'probeStops' : 'loadStops';
  const left = script[key] ?? 0;
  if (left === 0) return;
  script[key] = left - 1;
  throw new ChildStopped('The voice host stopped.');
};

/** A clock whose limits run only when the test calls them. */
const clockOf = (limits: (() => void)[] = []) => ({
  after: (_wait: unknown, run: () => void) => {
    limits.push(run);
    return () => undefined;
  },
});

function server(options: { tamper?: string } = {}) {
  const requested: string[] = [];
  return {
    requested,
    http: {
      request: async (url: string) => {
        requested.push(url);
        const text = bodies.get(url);
        if (text === undefined) return new Response('no', { status: 404 });
        return new Response(
          options.tamper !== undefined && url.includes(`/${options.tamper}/`) ? body('forged!!') : body(text),
        );
      },
    },
  };
}

const nativeParts = (target: NativeTarget | undefined, threads = 4): NativeParts => ({
  target,
  threads: () => threads,
  platform: 'test-x64',
});

class ReplyThreadFake implements ReplyThread {
  terminated = false;
  private ended: (() => void)[] = [];
  constructor(
    readonly requests: ReplyCall[],
    private readonly script: Script,
  ) {}
  async call(request: ReplyCall) {
    this.requests.push(request);
    if (this.terminated) throw new Error('stopped');
    switch (request.kind) {
      case 'probe':
        stopUnder(this.script, 'probe');
        if (this.script.probeFails)
          throw new Error('The reply voice could not probe: libstdc++.so.6: cannot open shared object file.');
        return { id: 1, ok: true as const, kind: 'probe' as const, version: NATIVE_VERSION };
      case 'release':
        if (this.script.releaseFails) throw new Error('the worker is gone');
        return { id: 1, ok: true as const, kind: 'release' as const };
      case 'load':
        if (request.engine === 'native') stopUnder(this.script, 'load');
        if (request.engine === 'native') await this.script.loadGates?.shift();
        if (request.engine === 'wasm' && this.script.wasmLoadError !== undefined)
          throw new Error(this.script.wasmLoadError);
        if (request.engine === 'native' && this.script.nativeLoadBreaks)
          throw new Error('the voice host opened no thread');
        if (request.engine === 'native' && this.script.nativeLoadFails)
          throw new Error('The reply voice could not load: the graph would not build.');
        return {
          id: 1,
          ok: true as const,
          kind: 'load' as const,
          loadMs: 900,
          memoryMb: request.engine === 'native' ? 400 : 512,
        };
      case 'speak':
        return {
          id: 1,
          ok: true as const,
          kind: 'speak' as const,
          samples: new Float32Array(16_000).fill(0.1),
          speakMs: 300,
        };
    }
  }
  async terminate() {
    this.terminated = true;
    for (const listener of this.ended) listener();
  }
  onEnd(listener: () => void) {
    this.ended.push(listener);
  }
}

function replyEngine(
  options: {
    script?: Script;
    target?: NativeTarget | undefined;
    threads?: number;
    tamper?: string;
    free?: number;
    files?: Files;
    limits?: (() => void)[];
    /** Room in memory for the voice, as the room keeper answers it. */
    room?: (model: string, test?: TestWait) => Promise<() => void>;
    pace?: ReplyPace;
  } = {},
) {
  const files = options.files ?? new Files();
  files.free = options.free;
  const net = server(options.tamper === undefined ? {} : { tamper: options.tamper });
  const requests: ReplyCall[] = [];
  const logged: string[] = [];
  const engine = new ReplyVoiceEngine({
    http: net.http,
    files,
    machine: () => 'Studio Mac',
    clock: clockOf(options.limits),
    start: () => new ReplyThreadFake(requests, options.script ?? {}),
    ...(options.room === undefined ? {} : { room: options.room }),
    log: { info: m => void logged.push(m), warn: m => void logged.push(m) },
    catalog: REPLY_CATALOG,
    nativeModel: REPLY_FP32,
    native: nativeParts('target' in options ? options.target : TARGET, options.threads),
    ...(options.pace === undefined ? {} : { pace: options.pace }),
  });
  return { engine, files, requested: net.requested, requests, logged };
}

const SHARED = ['voices', 'tokens', 'lexicon'];
const total = (list: readonly EngineFile[]): number => list.reduce((sum, file) => sum + file.bytes, 0);

describe('the native catalog', () => {
  test('pins every target: three files, from the CDN, at the one version, by size and SHA-256', () => {
    expect(NATIVE_TARGETS.map(target => target.key)).toEqual(['linux-x64', 'linux-arm64', 'darwin-arm64']);
    for (const target of NATIVE_TARGETS) {
      expect(target.files).toHaveLength(3);
      expect(target.files[0]?.role).toBe(NATIVE_ADDON_ROLE);
      for (const file of target.files) {
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/u);
        expect(file.bytes).toBeGreaterThan(100_000);
        expect(file.url).toBe(`https://cdn.jsdelivr.net/npm/sherpa-onnx-${target.key}@${NATIVE_VERSION}/${file.role}`);
        // The loader finds the libraries by their own names, so a role is a bare file name.
        expect(file.role).toMatch(/^[A-Za-z0-9_][A-Za-z0-9._-]*$/u);
      }
    }
  });

  test('the native version is the WebAssembly runtime’s version: one pin of sherpa-onnx, not two', () => {
    expect(REPLY_FILES.find(file => file.role === 'runtime')?.url).toContain(`sherpa-onnx@${NATIVE_VERSION}/`);
  });

  test('a platform with no pinned library has no target, and the thread budget is four at most and never every core', () => {
    expect(nativeTargetFor('linux', 'x64')?.key).toBe('linux-x64');
    expect(nativeTargetFor('win32', 'x64')).toBeUndefined();
    expect(nativeTargetFor('linux', 'riscv64')).toBeUndefined();
    const on = (arch: string) => [1, 2, 3, 4, 5, 6, 8, 32, 128].map(processors => nativeThreads(processors, arch));
    expect(on('arm64')).toEqual([1, 1, 2, 3, 4, 4, 4, 4, 4]);
    // Two processors of an Intel or AMD computer are mostly one core.
    expect(on('x64')).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 4]);
    expect(NATIVE_MAX_THREADS).toBe(4);
  });

  test('the fp32 reply model is pinned to a commit, and is the file the speed measurement used', () => {
    expect(REPLY_NATIVE_MODEL.url).toMatch(/\/resolve\/[0-9a-f]{40}\/model\.onnx$/u);
    expect(REPLY_NATIVE_MODEL.sha256).toBe('b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11');
  });
});

describe('room in memory for the reply voice', () => {
  test('is asked before the load, given back after it, and a refusal loads nothing and tries nothing slower', async () => {
    let full = false;
    const said: string[] = [];
    const { engine, requests, logged } = replyEngine({
      room: async model => {
        if (full) throw new VoiceEngineError('no_memory', 'Voice needs about 0.8 GB.');
        said.push(model);
        return () => void said.push('over');
      },
    });
    await engine.install();
    await engine.settled();
    expect(said).toEqual(['reply-native', 'over']);
    requests.length = 0;
    full = true;
    await expect(engine.speak('hello')).rejects.toMatchObject({ code: 'no_memory' });
    // Still an installed voice: a call opened now is the machine's, never the device's (`One voice, always`).
    expect((await engine.view()).state).toBe('ready');
    expect(requests).toEqual([]);
    expect(logged).not.toContain('voice.reply.native_failed');
    full = false;
    await engine.speak('hello');
    expect(said).toEqual(['reply-native', 'over', 'reply-native', 'over']);
  });

  test("an Install's test may wait for it and the view says so meanwhile, a second press starts nothing, and a use never waits", async () => {
    const tests: (TestWait | undefined)[] = [];
    const room = Promise.withResolvers<void>();
    const { engine, requests } = replyEngine({
      room: async (_model, test) => {
        tests.push(test);
        test?.waits(true);
        await room.promise;
        test?.waits(false);
        return () => undefined;
      },
    });
    await engine.install();
    while (tests.length === 0) await Bun.sleep(1);
    expect(await engine.view()).toMatchObject({ state: 'installing', waiting: true });
    expect(await engine.install()).toMatchObject({ state: 'installing', waiting: true });
    expect([tests.length, tests[0]?.signal?.aborted]).toEqual([1, false]);
    room.resolve();
    await engine.settled();
    const done = await engine.view();
    expect([done.state, done.waiting]).toEqual(['ready', undefined]);
    expect(requests.filter(request => request.kind === 'load')).toHaveLength(1);
    await engine.speak('hello');
    expect(tests[1]).toBeUndefined();
  });

  test('an Install whose test finds no room ends with the sentence that has the numbers', async () => {
    const sentence =
      'Voice needs 0.8 GB, 0.4 GB is free. Nothing was started. Stop a ferret you do not need and try again.';
    const { engine } = replyEngine({
      room: async () => {
        throw new VoiceEngineError('no_memory', sentence);
      },
    });
    await engine.install();
    await engine.settled();
    expect(await engine.view()).toMatchObject({ state: 'failed', failure: { code: 'no_memory', sentence } });
  });

  test('a Cancel while the test waits is a Cancel, not a lack of memory', async () => {
    const waits = Promise.withResolvers<TestWait | undefined>();
    const { engine } = replyEngine({
      room: async (_model, test) => {
        waits.resolve(test);
        while (test?.signal?.aborted === false) await Bun.sleep(1);
        throw new VoiceEngineError('no_memory', 'Voice needs 0.8 GB.');
      },
    });
    await engine.install();
    await waits.promise;
    expect(await engine.cancelInstall()).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
  });

  test('is given back when the voice was unloaded while it was asked', async () => {
    let over = 0;
    let asking: PromiseWithResolvers<void> | undefined;
    const { engine, requests } = replyEngine({
      target: undefined,
      room: async () => {
        await asking?.promise;
        return () => {
          over += 1;
        };
      },
    });
    await engine.install();
    await engine.settled();
    requests.length = 0;
    asking = Promise.withResolvers<void>();
    const waiting = engine.speak('hello').catch((error: unknown) => error);
    await Bun.sleep(5);
    void engine.unload();
    asking.resolve();
    expect(await waiting).toMatchObject({ code: 'not_ready' });
    expect(over).toBe(2);
    expect(requests).toEqual([]);
  });
});

test('a thread whose start throws gives back the room it was given, and one that starts keeps it', () => {
  let back = 0;
  const giveBack = (): void => {
    back += 1;
  };
  expect(startedOr(giveBack, () => 'a thread')).toBe('a thread');
  expect(back).toBe(0);
  const fails = (): never => {
    throw new Error('no thread');
  };
  expect(() => startedOr(giveBack, fails)).toThrow('no thread');
  expect(back).toBe(1);
  expect(() => startedOr(undefined, fails)).toThrow('no thread');
});

describe('the reply voice, native first', () => {
  test('too slow is remembered of this engine, this model and this number of threads: with another one it is not measured yet', async () => {
    const first = replyEngine();
    await first.engine.install();
    await first.engine.settled();
    const slow = (voice: string, threads: number) =>
      replyEngine({
        files: first.files,
        threads,
        pace: new ReplyPace(
          { read: async () => ({ voice, slow: { at: 0, by: 'line' } }), write: async () => undefined },
          () => 1,
          { info: () => undefined },
        ),
      }).engine.view();
    const model = REPLY_FP32.sha256.slice(0, 12);
    expect((await slow(`native/${model}/4`, 4)).tooSlow).toBe(true);
    for (const [voice, threads] of [
      [`native/${model}/4`, 2],
      ['native/another-model/4', 4],
      [`wasm/${model}/1`, 4],
    ] as const)
      expect(await slow(voice, threads)).not.toHaveProperty('tooSlow');
  });

  test('installs the library, proves it loads, then the fp32 model; never fetches the WebAssembly files', async () => {
    const { engine, files, requested, requests } = replyEngine();
    expect((await engine.view()).sizeBytes).toBe(
      total([...REPLY_CATALOG.filter(f => SHARED.includes(f.role)), REPLY_FP32, ...TARGET.files]),
    );
    await engine.install();
    await engine.settled();
    const view = ReplyVoiceViewSchema.parse(await engine.view());
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'native', threads: 4 });
    expect(view.runtime?.sentence).toBe('Fast voice.');
    // The library comes first and is tried before the 326 MB model is downloaded.
    expect(requested.slice(0, 3)).toEqual(TARGET.files.map(file => file.url));
    // The proof is not a use: the voice is unloaded at once, and a native one is asked to free its models before its thread ends.
    expect(requests.map(r => r.kind)).toEqual(['probe', 'load', 'speak', 'speak', 'release']);
    expect(requested).not.toContain(REPLY_CATALOG.find(f => f.role === 'model')?.url);
    expect(requested).not.toContain(REPLY_CATALOG.find(f => f.role === 'runtime')?.url);
    expect(files.has('model')).toBe(false);
    expect(files.has('runtime')).toBe(false);
    expect(files.has('model-fp32')).toBe(true);
    expect(view.sizeBytes).toBe(view.doneBytes);
    expect(view.runtime?.upgradeBytes).toBeUndefined();
  });

  test('loads by path with the thread budget, and speaks through the native engine', async () => {
    const { engine, requests } = replyEngine({ threads: 3 });
    await engine.install();
    await engine.settled();
    requests.length = 0;
    const spoken = await engine.speak('hello');
    expect(spoken.samples.length).toBe(16_000);
    const load = requests.find(r => r.kind === 'load');
    expect(load).toMatchObject({
      engine: 'native',
      threads: 3,
      addon: `/state/voice/models/test/${NATIVE_ADDON_ROLE}`,
      paths: { model: '/state/voice/models/test/model-fp32' },
    });
    expect(load).not.toHaveProperty('runtime');
  });

  test('an idle or removed native voice frees its models before its thread ends; a WebAssembly one has nothing to free', async () => {
    const native = replyEngine();
    await native.engine.install();
    await native.engine.settled();
    native.requests.length = 0;
    await native.engine.speak('hello');
    await native.engine.unload();
    expect(native.requests.map(r => r.kind)).toEqual(['load', 'speak', 'release']);
    const wasm = replyEngine({ target: undefined });
    await wasm.engine.install();
    await wasm.engine.settled();
    wasm.requests.length = 0;
    await wasm.engine.speak('hello');
    await wasm.engine.unload();
    expect(wasm.requests.map(r => r.kind)).toEqual(['load', 'speak']);
  });

  test('a library that will not load is learned before the model is downloaded, and the install ends on WebAssembly with the reason', async () => {
    const { engine, files, requested, requests } = replyEngine({ script: { probeFails: true } });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.threads).toBe(1);
    expect(view.runtime?.detail).toContain('could not start');
    expect(view.runtime?.detail).toContain('libstdc++.so.6');
    expect(view.runtime?.sentence).not.toContain('libstdc++');
    expect(view.runtime?.upgradeBytes).toBeUndefined();
    expect(requested).not.toContain(REPLY_FP32.url);
    expect(requested).toContain(REPLY_CATALOG.find(f => f.role === 'model')?.url as string);
    // The native files are not kept: a restart must not try them again.
    for (const file of TARGET.files) expect(files.has(file.role)).toBe(false);
    expect(view.sizeBytes).toBe(total(REPLY_CATALOG));
    await engine.speak('hello');
    expect(requests.filter(r => r.kind === 'load').map(r => (r as { engine: string }).engine)).toEqual([
      'wasm',
      'wasm',
    ]);
  });

  test('a library that loads but cannot speak also ends on WebAssembly, and the fp32 model it downloaded is deleted', async () => {
    const { engine, files, requests } = replyEngine({ script: { nativeLoadFails: true } });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('the graph would not build');
    expect(files.has('model-fp32')).toBe(false);
    expect(requests.map(r => (r.kind === 'load' ? `load:${r.engine}` : r.kind))).toEqual([
      'probe',
      'load:native',
      'load:wasm',
      'speak',
      'speak',
    ]);
  });

  test('a library that is not the pinned file is refused, nothing of it kept, and the install does NOT quietly run WebAssembly', async () => {
    const { engine, files, requests } = replyEngine({ tamper: NATIVE_ADDON_ROLE });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('hash_mismatch');
    expect([...files.held.keys()]).toEqual([]);
    expect(requests).toEqual([]);
  });

  test('a library that was changed on disk after it was saved is not loaded, is deleted, and the voice falls back or says to install again', async () => {
    const native = replyEngine();
    await native.engine.install();
    await native.engine.settled();
    // Same length, different bytes: a size check would not see it. A daemon that starts later hashes the files before it loads.
    native.files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    const later = replyEngine({ files: native.files });
    await expect(later.engine.speak('hello')).rejects.toBeInstanceOf(VoiceEngineError);
    expect(native.files.has('libonnxruntime.so')).toBe(false);
    expect(later.requests.filter(r => r.kind === 'load')).toHaveLength(0);
    expect((await later.engine.view()).state).toBe('not_installed');

    // With the WebAssembly files there as well (a voice whose native files went bad), it carries on with them.
    const both = replyEngine();
    await both.engine.install();
    await both.engine.settled();
    expect((await both.engine.view()).runtime?.kind).toBe('native');
    for (const file of REPLY_CATALOG) both.files.replaceOnDisk(file.role, body(`reply ${file.role}`));
    both.files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    const restarted = replyEngine({ files: both.files });
    await restarted.engine.speak('hello');
    expect((await restarted.engine.view()).runtime?.kind).toBe('wasm');
  });

  test('a machine with no native build runs WebAssembly, downloads only its files, and says which machine it is', async () => {
    const { engine, requested } = replyEngine({ target: undefined });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('no native engine for test-x64');
    expect(view.runtime?.upgradeBytes).toBeUndefined();
    expect(requested.sort()).toEqual(REPLY_CATALOG.map(file => file.url).sort());
    expect(view.sizeBytes).toBe(total(REPLY_CATALOG));
  });

  test('the free-disk check counts the whole native plan before anything is downloaded', async () => {
    const { engine, requested } = replyEngine({ free: 10 });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('no_disk');
    expect(view.failure?.sentence).toContain('free disk space');
    expect(requested).toEqual([]);
  });

  test('a voice installed on WebAssembly can be upgraded: it says what that costs, and Install swaps the files', async () => {
    const { engine, files, requested } = replyEngine();
    for (const file of REPLY_CATALOG) files.replaceOnDisk(file.role, body(`reply ${file.role}`));
    const before = await engine.view();
    expect(before.state).toBe('ready');
    expect(before.runtime?.kind).toBe('wasm');
    expect(before.runtime?.upgradeBytes).toBe(total([REPLY_FP32, ...TARGET.files]));
    expect(before.runtime?.sentence).toContain('the fast voice is not installed yet');
    await engine.install();
    await engine.settled();
    const after = await engine.view();
    expect(after.runtime).toMatchObject({ kind: 'native' });
    expect(after.runtime?.upgradeBytes).toBeUndefined();
    // Only what was missing was fetched, and the WebAssembly model and runtime are dead weight once native runs.
    expect(requested).not.toContain(REPLY_CATALOG.find(f => f.role === 'model')?.url);
    expect(files.has('model')).toBe(false);
    expect(files.has('runtime')).toBe(false);
    expect(files.has('voices')).toBe(true);
  });

  test('a saved library that is not the pinned file is found by the probe, deleted, and the install says so rather than running WebAssembly', async () => {
    const files = new Files();
    // The same length as the pinned file, so the size check sees nothing: only the hash does.
    files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    const { engine } = replyEngine({ files });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(files.has('libonnxruntime.so')).toBe(false);
  });

  test('a voice on WebAssembly whose upgrade could not start native stays on WebAssembly and names why', async () => {
    const { engine, files, requests } = replyEngine({ script: { nativeLoadFails: true } });
    for (const file of REPLY_CATALOG) files.replaceOnDisk(file.role, body(`reply ${file.role}`));
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('the graph would not build');
    expect(view.runtime?.upgradeBytes).toBeUndefined();
    expect(requests.map(r => (r.kind === 'load' ? `load:${r.engine}` : r.kind))).toContain('load:wasm');
  });

  test('an unload still ends the thread when the worker cannot answer the release', async () => {
    const { engine, requests } = replyEngine({ script: { releaseFails: true } });
    await engine.install();
    await engine.settled();
    requests.length = 0;
    await engine.speak('hello');
    await engine.unload();
    expect(requests.map(r => r.kind)).toEqual(['load', 'speak', 'release']);
    expect((await engine.view()).loaded).toBe(false);
  });

  test('Remove deletes the native files with the models', async () => {
    const { engine, files } = replyEngine();
    await engine.install();
    await engine.settled();
    expect(files.has(NATIVE_ADDON_ROLE)).toBe(true);
    const removed = await engine.remove();
    expect(removed.state).toBe('not_installed');
    expect([...files.held.keys()]).toEqual([]);
  });
});

class SpeechThreadFake implements SpeechThread {
  terminated = false;
  private ended: (() => void)[] = [];
  constructor(
    readonly requests: SpeechCall[],
    private readonly script: Script,
  ) {}
  async call(request: SpeechCall) {
    this.requests.push(request);
    if (this.terminated) throw new Error('stopped');
    switch (request.kind) {
      case 'probe':
        stopUnder(this.script, 'probe');
        if (this.script.probeFails)
          throw new Error('The speech engine could not probe: libstdc++.so.6: cannot open shared object file.');
        return { id: 1, ok: true as const, kind: 'probe' as const, version: NATIVE_VERSION };
      case 'release':
        if (this.script.releaseFails) throw new Error('the worker is gone');
        return { id: 1, ok: true as const, kind: 'release' as const };
      case 'load':
        if (request.engine === 'native') stopUnder(this.script, 'load');
        if (request.engine === 'native') await this.script.loadGates?.shift();
        if (request.engine === 'wasm' && this.script.wasmLoadError !== undefined)
          throw new Error(this.script.wasmLoadError);
        if (request.engine === 'native' && this.script.nativeLoadBreaks)
          throw new Error('the voice host opened no thread');
        if (request.engine === 'native' && this.script.nativeLoadFails)
          throw new Error('The speech engine could not load: the graph would not build.');
        return {
          id: 1,
          ok: true as const,
          kind: 'load' as const,
          loadMs: 1500,
          memoryMb: request.engine === 'native' ? 900 : 1800,
        };
      case 'transcribe':
        return { id: 1, ok: true as const, kind: 'transcribe' as const, text: 'hello', decodeMs: 100 };
      case 'detect':
        return { id: 1, ok: true as const, kind: 'detect' as const, spans: [] };
    }
  }
  async terminate() {
    this.terminated = true;
    for (const listener of this.ended) listener();
  }
  onEnd(listener: () => void) {
    this.ended.push(listener);
  }
}

function speechEngine(
  options: {
    script?: Script;
    target?: NativeTarget | undefined;
    tamper?: string;
    files?: Files;
    limits?: (() => void)[];
  } = {},
) {
  const files = options.files ?? new Files();
  const net = server(options.tamper === undefined ? {} : { tamper: options.tamper });
  const requests: SpeechCall[] = [];
  const engine = new SpeechEngine({
    http: net.http,
    files,
    machine: () => 'Studio Mac',
    clock: clockOf(options.limits),
    start: () => new SpeechThreadFake(requests, options.script ?? {}),
    log: { info: () => undefined, warn: () => undefined },
    catalog: SPEECH_CATALOG,
    native: nativeParts('target' in options ? options.target : TARGET),
  });
  return { engine, files, requested: net.requested, requests };
}

describe('the speech engine, native first', () => {
  test('installs the library first, never the WebAssembly runtime, and loads the three graphs by path', async () => {
    const { engine, files, requested, requests } = speechEngine();
    const fresh = await engine.view();
    expect(fresh.sizeBytes).toBe(
      total([...SPEECH_CATALOG.filter(file => file.role !== 'sherpa-wasm'), ...TARGET.files]),
    );
    await engine.install();
    await engine.settled();
    const view = VoiceEngineViewSchema.parse(await engine.view());
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'native', threads: 4 });
    expect(requested.slice(0, 3)).toEqual(TARGET.files.map(file => file.url));
    expect(requested).not.toContain(SPEECH_CATALOG.find(f => f.role === 'sherpa-wasm')?.url as string);
    expect(files.has('sherpa-wasm')).toBe(false);
    expect(requests.map(r => r.kind)).toEqual(['probe', 'load', 'transcribe', 'release']);
    const load = requests.find(r => r.kind === 'load');
    expect(load).toMatchObject({
      engine: 'native',
      threads: 4,
      paths: {
        encoder: '/state/voice/models/test/encoder',
        decoder: '/state/voice/models/test/decoder',
        joiner: '/state/voice/models/test/joiner',
        tokens: '/state/voice/models/test/tokens',
      },
    });
    // Only Silero's two small files are sent as bytes: the big graphs are not read into the daemon at all.
    expect(Object.keys((load as { files: object }).files).sort()).toEqual(['ort-wasm', 'vad']);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('hello');
  });

  test('a turn told of a long quiet is decoded in two halves, and one that is told of none in one', async () => {
    const { engine, requests } = speechEngine();
    await engine.install();
    await engine.settled();
    const decodes = (): number => requests.filter(r => r.kind === 'transcribe').length;
    const before = decodes();
    const turn = await engine.openTurn();
    await turn.push(new Float32Array(4_000));
    turn.quiet?.();
    await turn.push(new Float32Array(4_000));
    expect((await turn.finish()).text).toBe('hello hello');
    expect(decodes() - before).toBe(2);
    const plain = await engine.openTurn();
    await plain.push(new Float32Array(4_000));
    await plain.push(new Float32Array(4_000));
    expect((await plain.finish()).text).toBe('hello');
    expect(decodes() - before).toBe(3);
  });

  test('a library that will not load ends on WebAssembly with the WebAssembly runtime fetched and every graph sent as bytes', async () => {
    const { engine, files, requests } = speechEngine({ script: { probeFails: true } });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('could not start');
    for (const file of TARGET.files) expect(files.has(file.role)).toBe(false);
    expect(files.has('sherpa-wasm')).toBe(true);
    const load = requests.find(r => r.kind === 'load');
    expect(load).toMatchObject({ engine: 'wasm' });
    expect(Object.keys((load as { files: object }).files).sort()).toEqual([...LOAD_ROLES].sort());
  });

  test('a library that is not the pinned file is refused and nothing of it is kept', async () => {
    const { engine, files } = speechEngine({ tamper: 'libonnxruntime.so' });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(files.has('libonnxruntime.so')).toBe(false);
    expect(files.has('encoder')).toBe(false);
  });

  test('a library that loads but cannot decode ends on WebAssembly with the reason, and the graphs it downloaded are deleted', async () => {
    const { engine, files, requests } = speechEngine({ script: { nativeLoadFails: true } });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('the graph would not build');
    for (const file of TARGET.files) expect(files.has(file.role)).toBe(false);
    expect(requests.map(r => (r.kind === 'load' ? `load:${r.engine}` : r.kind))).toEqual([
      'probe',
      'load:native',
      'load:wasm',
      'transcribe',
    ]);
  });

  test('a saved library that is not the pinned file is found by the probe and deleted, and the install says so', async () => {
    const files = new Files();
    files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    const { engine } = speechEngine({ files });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(files.has('libonnxruntime.so')).toBe(false);
  });

  test('a library changed on disk after it was saved is deleted at the next load; with the WebAssembly files there it carries on', async () => {
    const both = speechEngine();
    await both.engine.install();
    await both.engine.settled();
    expect((await both.engine.view()).runtime?.kind).toBe('native');
    for (const file of SPEECH_CATALOG) both.files.replaceOnDisk(file.role, body(`speech ${file.role}`));
    both.files.replaceOnDisk('sherpa-wasm', body('speech sherpa-wasm'));
    both.files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    const restarted = speechEngine({ files: both.files });
    expect((await restarted.engine.transcribe(new Float32Array(16_000))).text).toBe('hello');
    const view = await restarted.engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('were not the pinned ones');
    expect(both.files.has('libonnxruntime.so')).toBe(false);
    expect(restarted.requests.filter(r => r.kind === 'load').map(r => (r as { engine: string }).engine)).toEqual([
      'wasm',
    ]);

    // Without them it cannot load at all, and says to install again.
    const alone = speechEngine();
    await alone.engine.install();
    await alone.engine.settled();
    alone.files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    const later = speechEngine({ files: alone.files });
    await expect(later.engine.transcribe(new Float32Array(16_000))).rejects.toBeInstanceOf(VoiceEngineError);
  });

  test('a voice installed on WebAssembly can be upgraded; one whose native start failed stays on WebAssembly and says why', async () => {
    const { engine, files } = speechEngine();
    for (const file of SPEECH_CATALOG) files.replaceOnDisk(file.role, body(`speech ${file.role}`));
    files.replaceOnDisk('sherpa-wasm', body('speech sherpa-wasm'));
    const before = await engine.view();
    expect(before.runtime?.kind).toBe('wasm');
    expect(before.runtime?.upgradeBytes).toBeGreaterThan(0);
    expect(before.runtime?.sentence).toContain('the fast voice is not installed yet');

    const failing = speechEngine({ script: { nativeLoadFails: true } });
    for (const file of SPEECH_CATALOG) failing.files.replaceOnDisk(file.role, body(`speech ${file.role}`));
    failing.files.replaceOnDisk('sherpa-wasm', body('speech sherpa-wasm'));
    await failing.engine.install();
    await failing.engine.settled();
    const view = await failing.engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('the graph would not build');
    expect(view.runtime?.upgradeBytes).toBeUndefined();
  });

  test('an unload still ends the thread when the worker cannot answer the release', async () => {
    const { engine, requests } = speechEngine({ script: { releaseFails: true } });
    await engine.install();
    await engine.settled();
    requests.length = 0;
    await engine.transcribe(new Float32Array(16_000));
    await engine.unload();
    expect(requests.map(r => r.kind)).toEqual(['load', 'transcribe', 'release']);
  });

  test('a machine with no native build is exactly the WebAssembly engine it was', async () => {
    const { engine, requests } = speechEngine({ target: undefined });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('no native engine for test-x64');
    expect(requests.map(r => r.kind)).toEqual(['load', 'transcribe']);
  });
});

const loadsOf = (requests: readonly { kind: string }[]): string[] =>
  requests.flatMap(r => (r.kind === 'load' ? [(r as unknown as { engine: string }).engine] : []));

describe('every native load is hashed, and Switch works on a loaded WebAssembly voice', () => {
  test('reply voice: a library swapped on disk between two uses of one running daemon is refused, not loaded', async () => {
    const { engine, files, requests } = replyEngine();
    await engine.install();
    await engine.settled();
    await engine.speak('hello');
    await engine.unload();
    expect(loadsOf(requests)).toEqual(['native', 'native']);
    // Same length, different bytes, while the daemon keeps running: a once-per-process check would never look again.
    files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    // With the WebAssembly files there as well, it carries on with them and says why in a plain sentence.
    for (const file of REPLY_CATALOG) files.replaceOnDisk(file.role, body(`reply ${file.role}`));
    requests.length = 0;
    await engine.speak('hello');
    expect(loadsOf(requests)).toEqual(['wasm']);
    expect(files.has('libonnxruntime.so')).toBe(false);
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.detail).toContain('were not the pinned ones');
  });

  test('reply voice: the swapped library alone is refused with hash_mismatch and nothing is loaded', async () => {
    const { engine, files, requests } = replyEngine();
    await engine.install();
    await engine.settled();
    await engine.speak('hello');
    await engine.unload();
    files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    requests.length = 0;
    await expect(engine.speak('hello')).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(requests).toEqual([]);
  });

  test('reply voice: Switch to the fast engine with the WebAssembly voice loaded keeps the files and ends native', async () => {
    const { engine, files, requests } = replyEngine();
    for (const file of REPLY_CATALOG) files.replaceOnDisk(file.role, body(`reply ${file.role}`));
    await engine.speak('hello');
    expect((await engine.view()).loaded).toBe(true);
    expect(loadsOf(requests)).toEqual(['wasm']);
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('native');
    expect(view.runtime?.sentence).toBe('Fast voice.');
    expect(loadsOf(requests)).toEqual(['wasm', 'native']);
    for (const file of TARGET.files) expect(files.has(file.role)).toBe(true);
    expect(files.has('model-fp32')).toBe(true);
  });

  test('speech engine: a library swapped on disk between two uses of one running daemon is refused, not loaded', async () => {
    const { engine, files, requests } = speechEngine();
    await engine.install();
    await engine.settled();
    await engine.transcribe(new Float32Array(16_000));
    await engine.unload();
    expect(loadsOf(requests)).toEqual(['native', 'native']);
    files.replaceOnDisk('libonnxruntime.so', body('the runtimX'));
    requests.length = 0;
    await expect(engine.transcribe(new Float32Array(16_000))).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(requests).toEqual([]);
    expect(files.has('libonnxruntime.so')).toBe(false);
  });

  test('speech engine: a MODEL swapped on disk at the same size is refused and deleted, not loaded', async () => {
    const { engine, files, requests } = speechEngine();
    await engine.install();
    await engine.settled();
    await engine.transcribe(new Float32Array(16_000));
    await engine.unload();
    const original = files.held.get('encoder');
    expect(original).toBeDefined();
    files.replaceOnDisk('encoder', body('x'.repeat(original?.byteLength ?? 1)).slice(0, original?.byteLength));
    requests.length = 0;
    await expect(engine.transcribe(new Float32Array(16_000))).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(requests).toEqual([]);
    expect(files.has('encoder')).toBe(false);
  });

  test('reply voice: a MODEL swapped on disk at the same size is refused and deleted, not loaded', async () => {
    const { engine, files, requests } = replyEngine();
    await engine.install();
    await engine.settled();
    await engine.speak('hello');
    await engine.unload();
    const original = files.held.get('model-fp32');
    expect(original).toBeDefined();
    files.replaceOnDisk('model-fp32', body('x'.repeat(original?.byteLength ?? 1)).slice(0, original?.byteLength));
    requests.length = 0;
    await expect(engine.speak('hello')).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(requests).toEqual([]);
    expect(files.has('model-fp32')).toBe(false);
  });

  test('speech engine: Switch to the fast engine with the WebAssembly models loaded keeps the files and ends native', async () => {
    const { engine, files, requests } = speechEngine();
    for (const file of SPEECH_CATALOG) files.replaceOnDisk(file.role, body(`speech ${file.role}`));
    files.replaceOnDisk('sherpa-wasm', body('speech sherpa-wasm'));
    await engine.transcribe(new Float32Array(16_000));
    expect((await engine.view()).loaded).toBe(true);
    expect(loadsOf(requests)).toEqual(['wasm']);
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('native');
    expect(loadsOf(requests)).toEqual(['wasm', 'native']);
    for (const file of TARGET.files) expect(files.has(file.role)).toBe(true);
  });
});

describe('the voice host stops while the fast engine is installed', () => {
  /** What each engine was asked, in order: the probe, then the loads by engine. */
  const asked = (requests: readonly { readonly kind: string; readonly engine?: string }[]): string[] =>
    requests
      .filter(r => r.kind === 'probe' || r.kind === 'load')
      .map(r => (r.kind === 'load' ? `load:${r.engine}` : r.kind));
  const engines = [
    [
      'the reply voice',
      (script: Script, files = new Files()) => replyEngine({ script, files }),
      REPLY_CATALOG.map(file => [file.role, body(`reply ${file.role}`)] as const),
    ],
    [
      'the speech engine',
      (script: Script, files = new Files()) => speechEngine({ script, files }),
      [...SPEECH_CATALOG.map(file => file.role), 'sherpa-wasm'].map(role => [role, body(`speech ${role}`)] as const),
    ],
  ] as const;
  const use = async (engine: ReplyVoiceEngine | SpeechEngine): Promise<unknown> =>
    engine instanceof ReplyVoiceEngine
      ? await engine.speak('hello')
      : await engine.transcribe(new Float32Array(16_000));

  describe.each(engines)('%s', (_name, make, slower) => {
    test.each([
      ['the probe', { probeStops: 1 }, ['probe', 'probe', 'load:native']],
      ['the proof', { loadStops: 1 }, ['probe', 'load:native', 'load:native']],
    ] as const)('stopped once under %s: tried once more, and the fast engine stays', async (_step, script, calls) => {
      const { engine, files, requests } = make({ ...script });
      await engine.install();
      await engine.settled();
      const view = await engine.view();
      expect(view.state).toBe('ready');
      expect(view.runtime?.kind).toBe('native');
      // Nothing is said of the stop: the reasons stand in the detail, never in the sentence.
      expect(view.runtime?.detail).toBe('The fast native engine runs on up to 4 threads.');
      for (const file of TARGET.files) expect(files.has(file.role)).toBe(true);
      expect(asked(requests)).toEqual([...calls]);
    });

    test.each([
      ['twice under the probe', { probeStops: 2 }, ['probe', 'probe', 'load:wasm']],
      ['twice under the proof', { loadStops: 2 }, ['probe', 'load:native', 'load:native', 'load:wasm']],
      ['once under each', { probeStops: 1, loadStops: 1 }, ['probe', 'probe', 'load:native', 'load:wasm']],
    ] as const)('stopped %s: the slower engine, with the reason', async (_step, script, calls) => {
      const { engine, files, requests } = make({ ...script });
      await engine.install();
      await engine.settled();
      const view = await engine.view();
      expect(view.state).toBe('ready');
      expect(view.runtime?.kind).toBe('wasm');
      expect(view.runtime?.detail).toContain('The voice host stopped');
      for (const file of TARGET.files) expect(files.has(file.role)).toBe(false);
      expect(asked(requests)).toEqual([...calls]);
    });

    describe('Install is pressed again on a fast engine that works', () => {
      /** That engine, installed and proved, with what it was asked and what was fetched both forgotten. */
      const working = async (beside: 'alone' | 'with the slower engine beside it' = 'alone') => {
        const script: Script = {};
        const made = make(script);
        await made.engine.install();
        await made.engine.settled();
        expect((await made.engine.view()).runtime?.kind).toBe('native');
        made.requests.length = 0;
        made.requested.length = 0;
        if (beside !== 'alone') for (const [role, bytes] of slower) made.files.replaceOnDisk(role, bytes);
        return { ...made, script, before: [...made.files.held.keys()].sort() };
      };

      test.each([
        ['twice under the probe', { probeStops: 2 }],
        ['twice under the proof', { loadStops: 2 }],
        ['once under each', { probeStops: 1, loadStops: 1 }],
      ] as const)(
        'the voice host stops %s: every file stays, it goes on being the engine, and it works',
        async (_step, stops) => {
          const { engine, files, requests, requested, script, before } = await working();
          Object.assign(script, stops);
          await engine.install();
          await engine.settled();
          expect([...files.held.keys()].sort()).toEqual(before);
          expect(requested).toEqual([]);
          const view = await engine.view();
          expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
          expect(view.runtime?.sentence).toContain('The last Install did not finish');
          await use(engine);
          expect(asked(requests)).not.toContain('load:wasm');
          expect(asked(requests).at(-1)).toBe('load:native');
          // An Install that goes through takes the line away again.
          await engine.install();
          await engine.settled();
          expect((await engine.view()).runtime?.sentence).not.toContain('did not finish');
        },
      );

      test.each([
        ['open', { probeFails: true }],
        ['load', { nativeLoadFails: true }],
      ] as const)(
        'its own library refuses to %s: the slower engine takes over, no file goes, and the next start tries it again',
        async (_what, fails) => {
          const { engine, files, script, before } = await working();
          Object.assign(script, fails);
          await engine.install();
          await engine.settled();
          const view = await engine.view();
          expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'wasm' } });
          expect(view.runtime?.detail).toContain('could not start');
          for (const role of before) expect(files.has(role)).toBe(true);
          const later = make({}, files);
          await use(later.engine);
          expect(asked(later.requests)).toEqual(['load:native']);
        },
      );

      test.each(['alone', 'with the slower engine beside it'] as const)(
        'its load fails for a reason that is not its own (%s): it goes on being the engine and is tried at the next use',
        async beside => {
          const { engine, files, requests, requested, script, before } = await working(beside);
          script.nativeLoadBreaks = true;
          await engine.install();
          await engine.settled();
          expect([...files.held.keys()].sort()).toEqual(before);
          expect(requested).toEqual([]);
          const view = await engine.view();
          expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
          expect(view.runtime?.sentence).toContain('The last Install did not finish');
          script.nativeLoadBreaks = false;
          await use(engine);
          expect(asked(requests).at(-1)).toBe('load:native');
        },
      );

      test('its library refuses to load with the slower engine beside it: that one takes over, and says why', async () => {
        const { engine, files, script, before } = await working('with the slower engine beside it');
        script.nativeLoadFails = true;
        await engine.install();
        await engine.settled();
        const view = await engine.view();
        expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'wasm' } });
        expect(view.runtime?.detail).toContain('the graph would not build');
        expect(view.runtime?.sentence).not.toContain('did not finish');
        expect([...files.held.keys()].sort()).toEqual(before);
      });

      test.each([
        ['refuses too', 'The speech engine could not load: the runtime is broken.', 'the runtime is broken'],
        ['cannot be started', 'no thread for the slower engine', 'no thread for the slower engine'],
      ])(
        'its library refuses to load and the slower engine beside it %s: failed with both reasons, no file goes, the next start tries it again',
        async (_what, wasmLoadError, second) => {
          const { engine, files, script, before } = await working('with the slower engine beside it');
          Object.assign(script, { nativeLoadFails: true, wasmLoadError });
          await engine.install();
          await engine.settled();
          const view = await engine.view();
          expect(view).toMatchObject({ state: 'failed', failure: { code: 'load_failed' } });
          expect(view.failure?.detail).toContain('the graph would not build');
          expect(view.failure?.detail).toContain(second);
          expect([...files.held.keys()].sort()).toEqual(before);
          const later = make({}, files);
          await use(later.engine);
          expect(asked(later.requests)).toEqual(['load:native']);
        },
      );

      test('its load fails for a reason that is not its own and the slower engine refuses: that refusal is not blamed on it', async () => {
        const { engine, files, requests, script, before } = await working('with the slower engine beside it');
        Object.assign(script, {
          nativeLoadBreaks: true,
          wasmLoadError: 'The speech engine could not load: the runtime is broken.',
        });
        await engine.install();
        await engine.settled();
        expect(await engine.view()).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
        expect([...files.held.keys()].sort()).toEqual(before);
        script.nativeLoadBreaks = false;
        await use(engine);
        expect(asked(requests).at(-1)).toBe('load:native');
      });

      test('Cancel while its library refuses to load: it is as it was, and is tried at the next use', async () => {
        const { engine, files, requests, script, before } = await working();
        let cancelled: Promise<unknown> | undefined;
        script.nativeLoadFails = true;
        script.onNative = kind => {
          if (kind === 'load') cancelled ??= engine.cancelInstall();
        };
        await engine.install();
        await engine.settled();
        await cancelled;
        expect(cancelled).toBeDefined();
        expect([...files.held.keys()].sort()).toEqual(before);
        const view = await engine.view();
        expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
        expect(view.runtime?.sentence).toContain('You cancelled it');
        script.nativeLoadFails = false;
        await use(engine);
        expect(asked(requests).at(-1)).toBe('load:native');
      });

      test('its library refuses and the slower engine cannot be saved: failed with both reasons, no file goes', async () => {
        const { engine, files, script, before } = await working();
        script.probeFails = true;
        files.put = async () => {
          throw new VoiceEngineError('write_failed', 'the disk is full');
        };
        await engine.install();
        await engine.settled();
        const view = await engine.view();
        expect(view).toMatchObject({ state: 'failed', failure: { code: 'write_failed' } });
        expect(view.failure?.detail).toContain('libstdc++.so.6');
        expect([...files.held.keys()].sort()).toEqual(before);
      });

      test('one of its files is damaged: only that one is replaced, the library stays', async () => {
        const { engine, files, requested } = await working();
        const saved = files.held.get('tokens') as Uint8Array;
        files.replaceOnDisk(
          'tokens',
          Uint8Array.from(saved, (value, at) => (at === 0 ? value ^ 1 : value)),
        );
        await engine.install();
        await engine.settled();
        expect((await engine.view()).state).toBe('ready');
        expect(files.held.get('tokens')).toEqual(saved);
        for (const file of TARGET.files) expect(files.has(file.role)).toBe(true);
        expect(requested.filter(url => TARGET.files.some(file => file.url === url))).toEqual([]);
      });
    });

    test.each([
      ['the probe', 'probe'],
      ['the proof', 'load'],
    ] as const)(
      'Cancel under the second try of %s, which stops too: the fast engine that was already here keeps its files',
      async (_step, kind) => {
        const script: Script = {};
        const { engine, files, requests } = make(script);
        await engine.install();
        await engine.settled();
        const before = [...files.held.keys()].sort();
        requests.length = 0;
        let tries = 0;
        let cancelled: Promise<unknown> | undefined;
        script[kind === 'probe' ? 'probeStops' : 'loadStops'] = 2;
        script.onNative = asking => {
          if (asking !== kind) return;
          tries += 1;
          if (tries === 2) cancelled = engine.cancelInstall();
        };
        await engine.install();
        await engine.settled();
        await cancelled;
        expect(tries).toBe(2);
        expect([...files.held.keys()].sort()).toEqual(before);
        const view = await engine.view();
        expect(view.state).toBe('ready');
        expect(view.runtime?.kind).toBe('native');
        expect(asked(requests)).not.toContain('load:wasm');
      },
    );

    test('Cancel while the engine is unloaded, just before the fast files would be deleted: they stay', async () => {
      const script: Script = {};
      const { engine, files } = make(script);
      await engine.install();
      await engine.settled();
      const before = [...files.held.keys()].sort();
      let probes = 0;
      let cancelled: Promise<unknown> | undefined;
      script.probeFails = true;
      script.onNative = () => {
        probes += 1;
      };
      const unload = engine.unload.bind(engine);
      engine.unload = async () => {
        await unload();
        if (probes === 1) cancelled ??= engine.cancelInstall();
      };
      await engine.install();
      await engine.settled();
      await cancelled;
      expect(cancelled).toBeDefined();
      expect([...files.held.keys()].sort()).toEqual(before);
      expect((await engine.view()).runtime?.kind).toBe('native');
    });

    test('a library that will not load is not tried again', async () => {
      const { engine, requests } = make({ probeFails: true });
      await engine.install();
      await engine.settled();
      expect((await engine.view()).runtime?.kind).toBe('wasm');
      expect(asked(requests)).toEqual(['probe', 'load:wasm']);
    });

    test.each([
      ['the first try', 1],
      ['the second try', 2],
    ] as const)('Cancel during %s ends the install: no slower engine is fetched', async (_try, at) => {
      let tries = 0;
      let cancelled: Promise<unknown> | undefined;
      const { engine, files, requests } = make({
        probeStops: 2,
        onNative: () => {
          tries += 1;
          if (tries === at) cancelled = engine.cancelInstall();
        },
      });
      await engine.install();
      await engine.settled();
      await cancelled;
      const view = await engine.view();
      expect(view.failure?.code).toBe('cancelled');
      expect([...files.held.keys()]).toEqual([]);
      expect(asked(requests)).toEqual(Array.from({ length: at }, () => 'probe'));
    });
  });
});

describe('a native load that was given up and fails late', () => {
  for (const which of ['reply voice', 'speech engine'] as const)
    test(`the ${which} that has taken its place is not blamed: it runs on, and is what the next load starts`, async () => {
      const script: Script = {};
      const limits: (() => void)[] = [];
      const late = Promise.withResolvers<void>();
      const built = which === 'reply voice' ? replyEngine({ script, limits }) : speechEngine({ script, limits });
      const use = async (): Promise<unknown> =>
        'speak' in built.engine
          ? await built.engine.speak('One.')
          : await built.engine.transcribe(new Float32Array(16_000));
      const loads = (): string[] =>
        (built.requests as readonly { kind: string; engine?: string }[]).flatMap(request =>
          request.kind === 'load' ? [request.engine ?? ''] : [],
        );
      await built.engine.install();
      await built.engine.settled();
      expect(loads()).toEqual(['native']);
      const healthy = (await built.engine.view()).runtime?.detail;
      script.loadGates = [late.promise];
      const old = use().catch((error: unknown) => error);
      await Bun.sleep(10);
      expect(loads()).toHaveLength(2);
      await built.engine.unload();
      const limit = limits.at(-1);
      const next = use();
      await Bun.sleep(10);
      expect(loads()).toHaveLength(2); // held back by the one that has not landed
      limit?.();
      await next;
      late.reject(new Error(`The ${which} could not load: the graph would not build.`));
      expect(await old).toMatchObject({ code: 'not_ready' });
      const view = await built.engine.view();
      expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
      expect(view.runtime?.detail).toBe(healthy);
      await built.engine.unload();
      await use();
      expect(loads()).toEqual(['native', 'native', 'native', 'native']);
    });
});
