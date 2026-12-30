import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { ENGINE_HOSTS, VoiceEngineError, VoiceEngineViewSchema } from '../../../contract/index.ts';
import { fakeCodecs } from '../../support/daemon/stream-codec.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { TestWait } from '../../../daemon/lib/room/room-keeper.ts';
import type { EnginePathsPort, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES, type SpeechCall } from '../../../daemon/lib/engine/protocol.ts';
import {
  GOOGLE_CHOICES,
  GOOGLE_LIB_ROLE,
  GOOGLE_MODEL_ROLE,
  GOOGLE_SMALL_MODEL,
  GOOGLE_SMALL_MODEL_ROLE,
  GOOGLE_TARGETS,
  GOOGLE_MODEL,
  type GoogleChoice,
  type GoogleLibrary,
  type GoogleParts,
  googleTargetFor,
} from '../../../daemon/lib/google/catalog.ts';
import type { GoogleCall } from '../../../daemon/lib/google/protocol.ts';
import { type GoogleThread, TurnUnavailable } from '../../../daemon/lib/google/turns.ts';
import { NATIVE_ADDON_ROLE } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped, INSTALL_MADE_ROOM, MadeRoom } from '../../../daemon/lib/native/stopped.ts';
import { zip } from '../../support/daemon/zip.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import { voiceStreamAccept } from '../../../daemon/lib/stream/accept.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * Google's engine inside the machine speech engine, against fakes: tiny files, a scripted child. What is proved is the DECISIONS
 * (what is fetched and when, what is refused and kept, which engine runs, what is said when Google's cannot), not the library:
 * `tests/realworld/` runs the real one.
 */

const body = (text: string) => new TextEncoder().encode(text);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const pin = (role: string, text: string, host = 'huggingface.co'): EngineFile & { readonly text: string } => ({
  role,
  label: role,
  url: `https://${host}/x/${role}/${sha(body(text)).slice(0, 8)}`,
  bytes: body(text).byteLength,
  sha256: sha(body(text)),
  text,
});

const LIB = body('the google library, as the wheel holds it');
const WHEEL = zip([
  { name: 'mediapipe/__init__.py', bytes: body('# python') },
  { name: 'mediapipe/tasks/c/libmediapipe.so', bytes: LIB, deflate: true },
]);
const LIBRARY: GoogleLibrary = {
  role: GOOGLE_LIB_ROLE,
  label: 'Google speech library',
  url: 'https://files.pythonhosted.org/x/mediapipe.whl',
  bytes: LIB.byteLength,
  sha256: sha(LIB),
  wheel: {
    url: 'https://files.pythonhosted.org/x/mediapipe.whl',
    bytes: WHEEL.byteLength,
    sha256: sha(WHEEL),
    entry: 'mediapipe/tasks/c/libmediapipe.so',
  },
};
const SMALL = pin(GOOGLE_SMALL_MODEL_ROLE, 'the small google model', 'github.com');
const NATIVE_ADDON = pin(NATIVE_ADDON_ROLE, 'the native addon');
const MODEL = pin(GOOGLE_MODEL_ROLE, 'the google model');
const SPEECH: readonly (EngineFile & { readonly text: string })[] = LOAD_ROLES.map(role => pin(role, `speech ${role}`));

const bodies = new Map<string, Uint8Array>([
  [LIBRARY.wheel.url, WHEEL],
  [MODEL.url, body(MODEL.text)],
  [SMALL.url, body(SMALL.text)],
]);
for (const file of SPEECH) bodies.set(file.url, body(file.text));
bodies.set(NATIVE_ADDON.url, body(NATIVE_ADDON.text));

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>();
  readonly reads: string[] = [];
  /** What the disk says it has free (nothing said by default). */
  free: number | undefined = undefined;
  /** Answers given first, one per ask, before `free`: a disk that has room for one step and not the next. */
  readonly freeFirst: number[] = [];
  async identity() {
    return undefined; // no identity: every file is hashed again at every load, as a port that cannot say does
  }
  pathOf(file: { role: string }) {
    return `/state/voice/models/test/${file.role}`;
  }
  async freeBytes() {
    return this.freeFirst.shift() ?? this.free;
  }
  async size(file: { role: string }) {
    return this.held.get(file.role)?.byteLength;
  }
  async read(file: { role: string }) {
    this.reads.push(file.role);
    return this.held.get(file.role)?.slice();
  }
  async verify(wanted: readonly EngineFile[]) {
    return verifyHeld(this.held, wanted, role => this.reads.push(role));
  }
  async put(file: EngineFile, chunks: AsyncIterable<Uint8Array>) {
    await putHeld(this.held, file, chunks);
  }
  async remove(file: { role: string }) {
    this.held.delete(file.role);
  }
  has(role: string) {
    return this.held.has(role);
  }
}

interface Script {
  probeFails?: string;
  loadFails?: string;
  /** Called by every google call; may throw to be a child that stopped. */
  onCall?: (request: GoogleCall) => void;
  /** A load waits for this before it answers: a library that is slow to start. */
  loadGate?: Promise<void>;
}

class FakeGoogle implements GoogleThread {
  ended: ((stopped?: string) => void)[] = [];
  terminated = false;
  constructor(
    readonly calls: GoogleCall[],
    private readonly script: Script,
  ) {}
  async call(request: GoogleCall) {
    this.calls.push(request);
    if (this.terminated) throw new ChildStopped('The speech engine was stopped.');
    this.script.onCall?.(request);
    switch (request.kind) {
      case 'probe':
        if (this.script.probeFails !== undefined)
          throw new Error(`The speech engine could not probe: ${this.script.probeFails}`);
        return { id: 1, ok: true as const, kind: 'probe' as const };
      case 'load':
        await this.script.loadGate;
        if (this.script.loadFails !== undefined)
          throw new Error(`The speech engine could not load: ${this.script.loadFails}`);
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 700, memoryMb: 1400 };
      case 'push':
        return { id: 1, ok: true as const, kind: 'push' as const, words: 'hello' };
      case 'finish':
        return { id: 1, ok: true as const, kind: 'finish' as const, text: 'hello there', decodeMs: 9 };
      case 'reset':
        return { id: 1, ok: true as const, kind: 'reset' as const };
      case 'release':
        return { id: 1, ok: true as const, kind: 'release' as const };
    }
  }
  async terminate() {
    if (this.terminated) return;
    this.terminated = true;
    for (const listener of this.ended) listener();
  }
  onEnd(listener: (stopped?: string) => void) {
    this.ended.push(listener);
  }
  /** The host ends on its own: a crash. */
  crash(sentence: string) {
    this.terminated = true;
    for (const listener of this.ended) listener(sentence);
  }
}

/** Today's engine, as a worker thread: loads, decodes one fixed sentence, and finds one span. It also loads voice detection alone. */
class FakeVoice implements SpeechThread {
  terminated = false;
  constructor(
    readonly calls: SpeechCall[],
    private readonly loadFails?: string,
    private readonly nativeRuns = false,
    private readonly vadFails?: () => string | undefined,
    private readonly nativeLoadFails?: () => string | undefined,
    private readonly loadGate?: () => Promise<void> | undefined,
  ) {}
  async call(request: SpeechCall) {
    this.calls.push(request);
    switch (request.kind) {
      case 'load':
        if (this.loadFails !== undefined) throw new Error(this.loadFails);
        await this.loadGate?.();
        if (request.engine === 'vad' && this.vadFails?.() !== undefined) throw new Error(this.vadFails());
        if (request.engine === 'native' && this.nativeLoadFails?.() !== undefined)
          throw new Error(this.nativeLoadFails());
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 50, memoryMb: 10 };
      case 'transcribe':
        return { id: 1, ok: true as const, kind: 'transcribe' as const, text: 'built in words', decodeMs: 30 };
      case 'detect':
        return { id: 1, ok: true as const, kind: 'detect' as const, spans: [{ start: 0, end: 1 }] };
      case 'probe':
        if (this.nativeRuns) return { id: 1, ok: true as const, kind: 'probe' as const, version: 'test' };
        throw new Error('not used here');
      case 'release':
        if (this.nativeRuns) return { id: 1, ok: true as const, kind: 'release' as const };
        throw new Error('not used here');
      default:
        throw new Error('not used here');
    }
  }
  async terminate() {
    this.terminated = true;
  }
  private readonly ended: ((stopped?: string) => void)[] = [];
  onEnd(listener: (stopped?: string) => void) {
    this.ended.push(listener);
  }
  /** The thread ends on its own: a native host that crashed. */
  crash(sentence: string) {
    this.terminated = true;
    for (const listener of this.ended) listener(sentence);
  }
}

function rig(
  options: {
    script?: Script;
    google?: Partial<GoogleParts> | 'none';
    tamper?: string;
    files?: Files;
    withTarget?: boolean;
    noStart?: boolean;
    spawnFails?: boolean;
    /** This machine has a native build too (its addon is a small pinned file). */
    native?: boolean;
    /** That native build starts (without this its addon will not even load). */
    nativeRuns?: boolean;
    /** The built-in engine's worker cannot load: it throws this. */
    wasmLoadFails?: string;
    /** The voice detection beside Google's engine cannot load: it throws this, read at each load. */
    vadFails?: () => string | undefined;
    /** The fast engine beside it cannot load: it throws this, read at each load. */
    nativeLoadFails?: () => string | undefined;
    /** A load of today's engines waits for this before it answers, read at each load. */
    voiceGate?: () => Promise<void> | undefined;
    /** A download whose address contains this answers 404. */
    notFound?: string;
    /** This build has the small Google model. */
    small?: boolean;
    /** The person's pick, read at each use: a test moves it. */
    pick?: { current: GoogleChoice | undefined };
    /** Room in memory for each model, as the room keeper answers it. */
    room?: (model: string, fastByInstall?: boolean, test?: TestWait) => Promise<() => void>;
    /** Stands in for the engine's clock (by default nothing it waits for ever comes). */
    after?: (wait: unknown, run: () => void) => () => void;
    /** A download whose address contains this answers these bytes instead (the right size or not). */
    serve?: { readonly match: string; readonly bytes: Uint8Array };
  } = {},
) {
  const files = options.files ?? new Files();
  const requested: string[] = [];
  const logged: string[] = [];
  const speechCalls: SpeechCall[] = [];
  const googleCalls: GoogleCall[] = [];
  const hosts: FakeGoogle[] = [];
  const voices: FakeVoice[] = [];
  const parts: GoogleParts | undefined =
    options.google === 'none'
      ? undefined
      : {
          target: { key: 'test-x64', library: LIBRARY },
          model: MODEL,
          platform: 'test-x64',
          ...(options.small === undefined || options.small === false ? {} : { small: { model: SMALL } }),
          ...options.google,
        };
  const engine = new SpeechEngine({
    http: {
      request: async url => {
        requested.push(url);
        const bytes = bodies.get(url);
        if (bytes === undefined || (options.notFound !== undefined && url.includes(options.notFound)))
          return new Response('no', { status: 404 });
        if (options.tamper !== undefined && url.includes(options.tamper)) return new Response(Buffer.from('forged!!'));
        if (options.serve !== undefined && url.includes(options.serve.match))
          return new Response(Buffer.from(options.serve.bytes));
        return new Response(Buffer.from(bytes));
      },
    },
    files,
    clock: { after: options.after ?? (() => () => undefined) },
    machine: () => 'Studio Mac',
    start: () => {
      const voice = new FakeVoice(
        speechCalls,
        options.wasmLoadFails,
        options.nativeRuns,
        options.vadFails,
        options.nativeLoadFails,
        options.voiceGate,
      );
      voices.push(voice);
      return voice;
    },
    ...(options.noStart === true
      ? {}
      : {
          startGoogle: () => {
            if (options.spawnFails === true) throw new Error('spawn failed: too many open files');
            const host = new FakeGoogle(googleCalls, options.script ?? {});
            hosts.push(host);
            return host;
          },
        }),
    ...(options.room === undefined ? {} : { room: options.room }),
    ...(options.pick === undefined ? {} : { choice: () => options.pick?.current }),
    log: { info: m => void logged.push(m), warn: m => void logged.push(m) },
    catalog: SPEECH,
    ...(options.native === true
      ? { native: { target: { key: 'test-x64', files: [NATIVE_ADDON] }, threads: () => 4, platform: 'test-x64' } }
      : {}),
    ...(parts === undefined ? {} : { google: parts }),
  });
  return { engine, files, requested, logged, speechCalls, googleCalls, hosts, voices };
}

const install = async (engine: SpeechEngine) => {
  await engine.install();
  await engine.settled();
  return VoiceEngineViewSchema.parse(await engine.view());
};

describe('room in memory for hearing', () => {
  test('is asked for each model right before it is loaded, and the load is said to be over', async () => {
    const said: string[] = [];
    const { engine } = rig({
      small: true,
      pick: { current: 'google-small' },
      room: async model => {
        said.push(model);
        return () => void said.push(`${model} over`);
      },
    });
    expect((await install(engine)).state).toBe('ready');
    expect(said).toEqual(['google-small', 'google-small over']);
  });

  test('the question says whether an Install would end on the fast engine: only where nobody picked Google and there is a fast one', async () => {
    const said: [string, boolean | undefined][] = [];
    const pick: { current: 'google' | undefined } = { current: 'google' };
    const { engine } = rig({
      native: true,
      nativeRuns: true,
      pick,
      room: async (model, fast) => {
        said.push([model, fast]);
        return () => undefined;
      },
    });
    await install(engine);
    pick.current = undefined;
    await engine.unload();
    await engine.warm();
    expect(said).toEqual([
      ['google', false],
      ['google', true],
    ]);
  });

  test.each([
    ['Google', {}],
    ['the native one', { native: true, nativeRuns: true }],
  ])(
    "an Install's test may wait for it, the view says so, a second press starts nothing, and a use never waits: %s",
    async (_which, machine) => {
      const tests: (TestWait | undefined)[] = [];
      const room = Promise.withResolvers<void>();
      const { engine } = rig({
        ...machine,
        room: async (_model, _fast, test) => {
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
      tests.length = 0;
      await engine.warm();
      expect(tests).toEqual([undefined]);
    },
  );

  test('an Install whose test finds no room ends with the sentence that has the numbers and what to choose instead', async () => {
    const sentence =
      'Voice needs 2.3 GB, 1.7 GB is free. Nothing was started. Stop a ferret, or choose “Google, small”.';
    const { engine } = rig({
      room: async () => {
        throw new VoiceEngineError('no_memory', sentence);
      },
    });
    expect(await install(engine)).toMatchObject({ state: 'failed', failure: { code: 'no_memory', sentence } });
  });

  test('a Cancel while the test waits is a Cancel, not a lack of memory and no fault of the engine', async () => {
    const waits = Promise.withResolvers<void>();
    const { engine, logged } = rig({
      room: async (_model, _fast, test) => {
        waits.resolve();
        while (test?.signal?.aborted === false) await Bun.sleep(1);
        throw new VoiceEngineError('no_memory', 'Voice needs 2.3 GB.');
      },
    });
    await engine.install();
    await waits.promise;
    expect(await engine.cancelInstall()).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect(logged).not.toContain('voice.engine.google_failed');
  });

  test('that is refused loads nothing, blames no engine and tries no other one; the next use asks again', async () => {
    let full = false;
    const asked: string[] = [];
    const { engine, hosts, voices, logged } = rig({
      native: true,
      nativeRuns: true,
      room: async model => {
        asked.push(model);
        if (full) throw new VoiceEngineError('no_memory', 'Voice needs about 1.1 GB.');
        return () => undefined;
      },
    });
    await install(engine);
    const before = [hosts.length, voices.length];
    asked.length = 0;
    full = true;
    await expect(engine.warm()).rejects.toMatchObject({ code: 'no_memory', message: 'Voice needs about 1.1 GB.' });
    expect(asked).toEqual(['native']);
    expect([hosts.length, voices.length]).toEqual(before);
    expect(logged).not.toContain('voice.engine.google_failed');
    full = false;
    await engine.warm();
    expect(asked).toEqual(['native', 'native']);
    expect((await engine.view()).loaded).toBe(true);
  });

  test.each([
    ['Google', {}],
    ['the native one', { native: true, nativeRuns: true }],
  ])('is given back when the engine was unloaded while it was asked: %s', async (_which, machine) => {
    let over = 0;
    let asking: PromiseWithResolvers<void> | undefined;
    const { engine } = rig({
      ...machine,
      room: async () => {
        await asking?.promise;
        return () => {
          over += 1;
        };
      },
    });
    await install(engine);
    expect(over).toBe(1);
    asking = Promise.withResolvers<void>();
    const waiting = engine.warm().catch((error: unknown) => error);
    await Bun.sleep(5);
    void engine.unload();
    asking.resolve();
    expect(await waiting).toMatchObject({ code: 'not_ready' });
    expect(over).toBe(2);
  });
});

describe('the Google catalog', () => {
  test('pins every platform: a wheel and its library by size and SHA-256, from PyPI; and one model at one commit', () => {
    expect(GOOGLE_TARGETS.map(target => target.key)).toEqual([
      'linux-x64',
      'linux-arm64',
      'darwin-arm64',
      'win32-x64',
      'win32-arm64',
    ]);
    for (const { key, library } of GOOGLE_TARGETS) {
      expect(library.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(library.wheel.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(library.wheel.url).toMatch(
        /^https:\/\/files\.pythonhosted\.org\/packages\/[0-9a-f/]+\/mediapipe-1\.2\.3-py3-none-[a-z0-9_]+\.whl$/u,
      );
      expect(library.wheel.entry).toMatch(/^mediapipe\/tasks\/c\/libmediapipe\.(so|dylib|dll)$/u);
      expect(library.bytes).toBeGreaterThan(library.wheel.bytes);
      expect(key).toMatch(/^(linux|darwin|win32)-(x64|arm64)$/u);
    }
    expect(GOOGLE_MODEL.url).toMatch(/\/resolve\/[0-9a-f]{40}\/parakeet_tdt_0\.6b_v3_5s_i8_stateful\.litertlm$/u);
    expect(GOOGLE_MODEL).toMatchObject({ bytes: 614_588_752, sha256: expect.stringMatching(/^[0-9a-f]{64}$/u) });
  });

  test('a platform with no wheel (an Intel Mac, a 32-bit machine) has no target', () => {
    expect(googleTargetFor('linux', 'x64')?.key).toBe('linux-x64');
    expect(googleTargetFor('darwin', 'x64')).toBeUndefined();
    expect(googleTargetFor('linux', 'riscv64')).toBeUndefined();
  });
});

describe('Google first', () => {
  test("Install fetches the library out of the wheel and proves it loads BEFORE the model is downloaded, then runs on Google; today's engine is never fetched", async () => {
    const { engine, files, requested, googleCalls } = rig();
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'google' });
    expect(view.runtime?.threads).toBeUndefined(); // no thread count is claimed: the library has no setting for it
    expect(view.runtime?.sentence).toBe('Fast voice.');
    expect(view.label).toContain('Google');
    expect(requested[0]).toBe(LIBRARY.wheel.url);
    expect(requested.indexOf(MODEL.url)).toBeGreaterThan(requested.indexOf(LIBRARY.wheel.url));
    expect(googleCalls.map(call => call.kind).slice(0, 2)).toEqual(['probe', 'load']);
    expect(googleCalls[0]).toMatchObject({ kind: 'probe', lib: `/state/voice/models/test/${GOOGLE_LIB_ROLE}` });
    expect(requested.filter(url => url === MODEL.url)).toHaveLength(1);
    // The library decides the model's format from its file name: it is loaded from a path that ends `.litertlm` (a bare role name is "lm_resources must not be null").
    expect(googleCalls[1]).toMatchObject({ kind: 'load', model: expect.stringMatching(/\.litertlm$/u) });
    // Only Google's files and the two small voice-detection ones: none of today's engine.
    expect(
      files.has(GOOGLE_LIB_ROLE) && files.has(GOOGLE_MODEL_ROLE) && files.has('vad') && files.has('ort-wasm'),
    ).toBe(true);
    for (const role of ['encoder', 'decoder', 'joiner', 'tokens', 'sherpa-wasm']) expect(files.has(role)).toBe(false);
    expect(files.held.get(GOOGLE_LIB_ROLE)).toEqual(LIB); // the library the wheel held, and nothing else of the wheel
    expect(view.sizeBytes).toBe(view.doneBytes);
    expect(view.selfTest).toMatchObject({ memoryMb: 1400 });
  });

  test("the proof is not a use: Google's child is ended again, so nothing stays resident", async () => {
    const { engine, hosts } = rig();
    await install(engine);
    expect(hosts.at(-1)?.terminated).toBe(true);
    expect((await engine.view()).loaded).toBe(false);
  });

  test('a turn on Google: voice detection runs in its own worker, the words come from the child, and the stream is one turn at a time', async () => {
    const { engine, googleCalls, speechCalls } = rig();
    await install(engine);
    googleCalls.length = 0;
    speechCalls.length = 0;
    expect(await engine.detectSpeech(new Float32Array(16_000))).toEqual([{ start: 0, end: 1 }]);
    const turn = await engine.openTurn();
    expect(await turn.push(new Float32Array(1_600))).toBe('hello');
    expect(await turn.finish()).toMatchObject({ text: 'hello there' });
    expect(googleCalls.map(call => call.kind)).toEqual(['load', 'push', 'finish']);
    expect(speechCalls.map(call => call.kind)).toEqual(['load', 'detect']);
    expect(speechCalls[0]).toMatchObject({ kind: 'load', engine: 'vad' });
  });

  test('every load hashes the library AND the model again, and no request is made at load time', async () => {
    const { engine, files, requested } = rig();
    await install(engine);
    files.reads.length = 0;
    const before = requested.length;
    await engine.detectSpeech(new Float32Array(16_000));
    expect(files.reads).toEqual(expect.arrayContaining([GOOGLE_LIB_ROLE, GOOGLE_MODEL_ROLE]));
    expect(requested).toHaveLength(before);
  });
});

/** Everything the page can show about what runs: the quiet line and, behind the (i), the reasons. */
const said = (runtime: { sentence: string; detail?: string | undefined } | undefined): string =>
  `${runtime?.sentence ?? ''} ${runtime?.detail ?? ''}`;

describe("Google cannot run here: today's engine runs, and the reason is said once", () => {
  test('an Intel Mac (no wheel for it): nothing of Google is fetched, and the sentence says why', async () => {
    const { engine, requested, logged } = rig({ google: { target: undefined, platform: 'darwin-x64' } });
    const view = await install(engine);
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).toStartWith('Slow voice, because ');
    expect(view.runtime?.detail).toContain('There is no Google speech engine for darwin-x64');
    expect(requested).not.toContain(LIBRARY.wheel.url);
    expect(requested).not.toContain(MODEL.url);
    expect(logged).not.toContain('voice.engine.google_unavailable');
  });

  test("no libEGL: the library fails its probe, the model is never downloaded, Google's files are removed, and the reason is said", async () => {
    const { engine, files, requested, logged } = rig({
      script: { probeFails: 'libEGL.so.1: cannot open shared object file' },
    });
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    // ONE quiet line: no library name, no path. The raw reason waits behind the (i).
    expect(view.runtime?.sentence).toStartWith('Slow voice, because ');
    expect(view.runtime?.sentence).not.toMatch(/libEGL|Google|could not start/u);
    expect(view.runtime?.detail).toContain(
      "Google's speech engine could not start on Studio Mac (libEGL.so.1: cannot open shared object file)",
    );
    expect(requested).toContain(LIBRARY.wheel.url);
    expect(requested).not.toContain(MODEL.url);
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
    expect(logged.filter(line => line === 'voice.engine.google_unavailable')).toHaveLength(1);
    // Voice mode works: today's engine decodes.
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  /** The voice host dies when Google's library is closed after a good probe: the next download meets the dead process. */
  const dyingAtClose = (files: Files, role: string, times: number) => {
    const put = files.put.bind(files);
    let left = times;
    files.put = async (file, chunks) => {
      if (file.role === role && left > 0) {
        left -= 1;
        throw new VoiceEngineError('write_failed', `${file.label} was not saved because the voice host stopped.`, {
          cause: new ChildStopped('The voice host stopped.'),
        });
      }
      await put(file, chunks);
    };
    return files;
  };

  test("the probe answers and the voice process dies as it closes: Google counts as unable to run here, its library goes, and Install ends ready on the machine's fast engine", async () => {
    const files = dyingAtClose(new Files(), MODEL.role, 1);
    const { engine, requested, googleCalls } = rig({
      native: true,
      nativeRuns: true,
      files,
      pick: { current: 'google' },
    });
    const view = await install(engine);
    expect(googleCalls.map(call => call.kind)).toEqual(['probe']);
    expect(view.state).toBe('ready');
    expect(view.runtime?.kind).toBe('native');
    expect(view.runtime?.sentence).not.toMatch(/Google|stopped|disk/u);
    expect(view.runtime?.detail).toContain('The voice host stopped');
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
    expect(files.has(NATIVE_ADDON.role)).toBe(true);
    expect(requested.filter(url => url === LIBRARY.wheel.url)).toHaveLength(1);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test('the same on a machine with no fast engine: the built-in one', async () => {
    const files = dyingAtClose(new Files(), MODEL.role, 1);
    const view = await install(rig({ files }).engine);
    expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'wasm' } });
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
  });

  test('the voice process stops under the other downloads too: the failure says that, never the disk', async () => {
    const files = dyingAtClose(new Files(), MODEL.role, 1);
    const put = files.put.bind(files);
    files.put = async (file, chunks) => {
      if (file.role === MODEL.role) return await put(file, chunks);
      throw new VoiceEngineError('write_failed', 'not saved', { cause: new ChildStopped('The voice host stopped.') });
    };
    const view = await install(rig({ files }).engine);
    expect(view.failure?.code).toBe('write_failed');
    expect(view.failure?.sentence).toBe(
      'The speech files could not be saved, because the voice process on this machine stopped. Try again.',
    );
  });

  test('memory ran short for the ferrets under every download: the failure says that, and that Install goes on from there', async () => {
    const files = new Files();
    files.put = async () => {
      throw new VoiceEngineError('write_failed', 'not saved', { cause: new MadeRoom() });
    };
    const view = await install(rig({ files }).engine);
    expect(view.failure).toMatchObject({ code: 'write_failed', sentence: INSTALL_MADE_ROOM });
  });

  describe("Google's engine already works here, and Install is pressed again", () => {
    /** The second Install, its library check under `check`. */
    const again = async (check: (engine: SpeechEngine) => void, script: Script = {}) => {
      const files = new Files();
      const { engine, requested } = rig({ native: true, nativeRuns: true, files, script, pick: { current: 'google' } });
      expect((await install(engine)).runtime?.kind).toBe('google');
      const before = [...files.held.keys()].sort();
      requested.length = 0;
      const verify = files.verify.bind(files);
      let checks = 0;
      files.verify = async wanted => {
        checks += 1;
        if (checks === 1) check(engine);
        return await verify(wanted);
      };
      const view = await install(engine);
      return { view, engine, requested, kept: [...files.held.keys()].sort(), before };
    };

    test('another engine takes the shared voice process down: Google stays, with every file, and nothing else is fetched', async () => {
      const { view, engine, requested, kept, before } = await again(() => {
        throw new ChildStopped('The voice host stopped.');
      });
      expect(kept).toEqual(before);
      expect(view.state).toBe('ready');
      expect(view.runtime?.kind).toBe('google');
      expect(requested).toEqual([]);
      expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('hello there');
    });

    test.each(['probe', 'load', 'push', 'finish'] as const)(
      'the shared voice process stops at its %s: Google stays, with every file, and works again',
      async step => {
        const script: Script = {};
        const { view, engine, requested, kept, before } = await again(() => {
          script.onCall = request => {
            if (request.kind === step) throw new ChildStopped('The voice host stopped.');
          };
        }, script);
        expect(kept).toEqual(before);
        expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
        expect(requested).toEqual([]);
        script.onCall = () => undefined;
        expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('hello there');
      },
    );

    test.each([
      ['the voice detection beside it will not load', 'vad'],
      ['a decode in its test fails', 'finish'],
      ['the voice process never opened its thread', 'probe'],
    ] as const)('%s: that is not Google refusing, so it stays, with every file', async (_words, what) => {
      const files = new Files();
      const script: Script = {};
      const broken: { vad?: string } = {};
      const { engine, requested } = rig({
        native: true,
        nativeRuns: true,
        files,
        script,
        pick: { current: 'google' },
        vadFails: () => broken.vad,
      });
      await install(engine);
      const before = [...files.held.keys()].sort();
      requested.length = 0;
      if (what === 'vad') broken.vad = 'silero would not start';
      else
        script.onCall = request => {
          if (request.kind === what) throw new Error('The voice host was asked for a program it does not have.');
        };
      const view = await install(engine);
      expect([...files.held.keys()].sort()).toEqual(before);
      expect(requested).toEqual([]);
      expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
      delete broken.vad;
      script.onCall = () => undefined;
      expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('hello there');
    });

    test('only a voice-detection file is damaged as its test loads: only that file goes, and the next Install fetches only that one, nothing picked', async () => {
      const files = new Files();
      await install(rig({ files }).engine);
      const { engine, requested } = rig({ native: true, nativeRuns: true, files });
      const vad = SPEECH.find(file => file.role === 'vad') as EngineFile;
      const verify = files.verify.bind(files);
      let damaged = true;
      files.verify = async wanted => {
        // The whole set is looked at once, by the load of the last test.
        if (damaged && wanted.some(file => file.role === MODEL.role) && wanted.some(file => file.role === 'vad')) {
          damaged = false;
          return [vad];
        }
        return await verify(wanted);
      };
      await install(engine);
      expect(files.has(GOOGLE_LIB_ROLE)).toBe(true);
      expect(files.has(GOOGLE_MODEL_ROLE)).toBe(true);
      expect(files.has('vad')).toBe(false);
      requested.length = 0;
      expect(await install(engine)).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
      expect(requested).toEqual([vad.url]);
    });

    test.each(['probeFails', 'loadFails'] as const)(
      'its own library refuses (%s): the fast engine takes over, and still not one of its files goes',
      async how => {
        const script: Script = {};
        const files = new Files();
        const { engine } = rig({ native: true, nativeRuns: true, files, script, pick: { current: 'google' } });
        await install(engine);
        const before = [...files.held.keys()];
        script[how] = 'libEGL.so.1: cannot open shared object file';
        expect(await install(engine)).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
        for (const role of before) expect(files.has(role)).toBe(true);
        // The next start of the daemon tries it again, and it works again.
        const later = rig({ native: true, nativeRuns: true, files, pick: { current: 'google' } });
        expect((await later.engine.transcribe(new Float32Array(16_000))).text).toBe('hello there');
        expect(later.requested).toEqual([]);
      },
    );

    test.each([
      ['takes over', undefined, 'native'],
      ['will not load either', 'The speech engine could not load: the graph would not build.', 'wasm'],
    ] as const)(
      'its own library refuses at the load of its test, with the fast engine installed beside it, which %s: Google gives way and says why, and its files stay',
      async (_words, nativeFails, runs) => {
        const script: Script = {};
        const files = new Files();
        const pick: { current: GoogleChoice | undefined } = { current: undefined };
        const beside: { broken?: string | undefined } = {};
        const { engine } = rig({
          native: true,
          nativeRuns: true,
          files,
          script,
          pick,
          nativeLoadFails: () => beside.broken,
        });
        expect((await install(engine)).runtime?.kind).toBe('native');
        pick.current = 'google';
        expect((await install(engine)).runtime?.kind).toBe('google');
        const google = [...files.held.keys()];
        script.loadFails = 'libEGL.so.1: cannot open shared object file';
        beside.broken = nativeFails;
        const view = await install(engine);
        expect(view).toMatchObject({ state: 'ready', runtime: { kind: runs } });
        expect(JSON.stringify(view.runtime)).toContain('libEGL.so.1');
        for (const role of google) expect(files.has(role)).toBe(true);
      },
    );

    test.each([
      ['the voice process stops at its load', () => new ChildStopped('The voice host stopped.')],
      ['its library refuses', () => new Error('The speech engine could not load: out of memory')],
    ] as const)(
      'only a voice-detection file is missing, and while Install repairs it %s: the model and the library stay, and work at the next start',
      async (_words, failure) => {
        const files = new Files();
        await install(rig({ files }).engine);
        files.held.delete('vad');
        const script: Script = {
          onCall: request => {
            if (request.kind === 'load') throw failure();
          },
        };
        const { engine, requested } = rig({ native: true, nativeRuns: true, files, script });
        await install(engine);
        expect(requested).not.toContain(MODEL.url);
        expect(files.has(GOOGLE_LIB_ROLE)).toBe(true);
        expect(files.has(GOOGLE_MODEL_ROLE)).toBe(true);
        const later = rig({ native: true, nativeRuns: true, files });
        expect((await later.engine.transcribe(new Float32Array(16_000))).text).toBe('hello there');
        expect(later.requested).toEqual([]);
      },
    );

    test('another chat holds the engine when its test wants it: Google stays, with every file', async () => {
      const script: Script = {};
      const { view, requested, kept, before } = await again(() => {
        script.onCall = request => {
          if (request.kind === 'push')
            throw new TurnUnavailable('Another voice chat is still being turned into words.');
        };
      }, script);
      expect(kept).toEqual(before);
      expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
      expect(requested).toEqual([]);
    });

    test('Cancel in the moment the process stops: Google stays, and it is still the one that runs', async () => {
      const { view, requested, kept, before } = await again(engine => {
        void engine.cancelInstall();
        throw new ChildStopped('The voice host stopped.');
      });
      expect(kept).toEqual(before);
      expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
      expect(view.runtime?.sentence).toContain('You cancelled it');
      expect(requested).toEqual([]);
    });

    test('Cancel as its test fails, before its files would be deleted: Google stays', async () => {
      const script: Script = {};
      const { view, kept, before } = await again(engine => {
        script.onCall = request => {
          if (request.kind !== 'probe') return;
          void engine.cancelInstall();
          throw new Error('libEGL.so.1: cannot open shared object file');
        };
      }, script);
      expect(kept).toEqual(before);
      expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
    });
  });

  test('a file the disk would not take is still the disk, and Google is not given up for it', async () => {
    const files = new Files();
    files.put = async () => {
      throw new VoiceEngineError('write_failed', 'not saved', { cause: new Error('ENOSPC') });
    };
    const { engine, requested } = rig({ native: true, files, pick: { current: 'google' } });
    const view = await install(engine);
    expect(view.failure).toMatchObject({ code: 'write_failed' });
    expect(view.failure?.sentence).toContain('free disk space');
    expect(requested).not.toContain(NATIVE_ADDON.url);
  });

  test('an Install after the reason was fixed tries Google again', async () => {
    const fail = { value: 'libEGL.so.1: cannot open shared object file' as string | undefined };
    const { engine } = rig({
      script: {
        onCall: request => {
          if (request.kind === 'probe' && fail.value !== undefined) throw new Error(fail.value);
        },
      },
    });
    expect((await install(engine)).runtime?.kind).toBe('wasm');
    fail.value = undefined;
    expect((await install(engine)).runtime?.kind).toBe('google');
  });

  test("a library that loads but whose model will not (a load error): Google is given up with the reason, and today's engine is installed", async () => {
    const { engine, files } = rig({ script: { loadFails: 'the model is not a litertlm file' } });
    const view = await install(engine);
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).not.toContain('litertlm');
    expect(view.runtime?.detail).toContain('the model is not a litertlm file');
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
    expect(files.has('encoder')).toBe(true);
  });

  test("a file changed on disk since it was saved is not loaded: it is deleted, and today's engine (installed before) takes over with the reason", async () => {
    const files = new Files();
    // Today's engine was installed first, on a machine that had no Google build yet.
    const before = rig({ files, google: 'none' });
    await install(before.engine);
    expect(files.has('encoder')).toBe(true);
    // The same folder, on a build that has Google: Install brings Google's files in beside it.
    const { engine, logged } = rig({ files });
    expect((await install(engine)).runtime?.kind).toBe('google');
    files.held.set(GOOGLE_LIB_ROLE, body('swapped by another program!!!!!!!!!!!!!!'));
    await engine.unload();
    files.held.set(
      GOOGLE_LIB_ROLE,
      LIB.map(byte => byte ^ 1),
    ); // same size, other bytes
    expect((await engine.detectSpeech(new Float32Array(16_000))).length).toBe(1);
    const after = await engine.view();
    expect(after.runtime).toMatchObject({ kind: 'wasm' });
    expect(after.runtime?.sentence).not.toContain('pinned');
    expect(after.runtime?.detail).toContain('its saved files were not the pinned ones, so they were deleted');
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
    expect(logged).toContain('voice.engine.google_failed');
  });

  test.each([GOOGLE_MODEL_ROLE, GOOGLE_LIB_ROLE])(
    'V-U2-r2 RED→GREEN: the Google %s present at the WRONG SIZE is Google failing (reason said, file deleted), not an absent engine',
    async role => {
      const files = new Files();
      await install(rig({ files, google: 'none' }).engine);
      const { engine } = rig({ files });
      expect((await install(engine)).runtime?.kind).toBe('google');
      await engine.unload();
      files.held.set(role, body('cut short')); // another size altogether
      expect((await engine.view()).runtime?.kind).toBe('google'); // the files are there: it is Google that is asked to start
      expect((await engine.detectSpeech(new Float32Array(16_000))).length).toBe(1); // today's engine carries on
      const after = await engine.view();
      expect(after.runtime).toMatchObject({ kind: 'wasm' });
      expect(after.runtime?.sentence).not.toContain('pinned');
      expect(after.runtime?.detail).toContain('its saved files were not the pinned ones, so they were deleted');
      expect(files.has(role)).toBe(false);
    },
  );

  test('with nothing to fall back to, the reason is said and Install is what fetches the built-in engine', async () => {
    const { engine, files } = rig();
    await install(engine);
    files.held.set(
      GOOGLE_LIB_ROLE,
      LIB.map(byte => byte ^ 1),
    );
    await engine.unload();
    await expect(engine.openTurn()).rejects.toThrow();
    const view = await engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.sentence).toBe('Speech could not start on Studio Mac. Try again.');
    expect(view.failure?.sentence).toContain('Try again');
    expect(view.failure?.detail).toContain("Google's speech engine could not start on Studio Mac");
    // Install is also the remedy: the swapped library was deleted when it failed its hash, so Install fetches it again and Google runs.
    expect((await install(engine)).runtime?.kind).toBe('google');
  });
});

describe('what Install refuses', () => {
  test('a wheel that is not the pinned one is refused and nothing of it is kept', async () => {
    const { engine, files } = rig({ tamper: 'mediapipe.whl' });
    const view = await install(engine);
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
  });

  test('a library inside the wheel that is not the pinned one is refused too, even from a genuine wheel', async () => {
    const other = body('another build of the library');
    const forged = zip([{ name: 'mediapipe/tasks/c/libmediapipe.so', bytes: other }]);
    const swapped = { ...LIBRARY, wheel: { ...LIBRARY.wheel, bytes: forged.byteLength, sha256: sha(forged) } };
    const { engine, files } = rig({ google: { target: { key: 'test-x64', library: swapped } } });
    bodies.set(swapped.wheel.url, forged);
    const view = await install(engine);
    bodies.set(LIBRARY.wheel.url, WHEEL);
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
  });

  test('a model that is not the pinned one is refused', async () => {
    const { engine, files } = rig({ tamper: GOOGLE_MODEL_ROLE });
    const view = await install(engine);
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
  });
});

describe('a fault in the library ends the child, never the daemon', () => {
  test('a crash mid-use fails what waited on it, the engine starts a new child at the next use, and voice detection is untouched', async () => {
    const { engine, hosts, logged } = rig();
    await install(engine);
    const turn = await engine.openTurn();
    const host = hosts.at(-1) as FakeGoogle;
    host.crash('it crashed (SIGSEGV)');
    await expect(turn.push(new Float32Array(1_600))).rejects.toBeInstanceOf(ChildStopped);
    expect(logged).toContain('voice.engine.native_stopped');
    // The daemon is fine: the next turn loads a new child and decodes.
    const next = await engine.openTurn();
    expect(hosts.at(-1)).not.toBe(host);
    // It hears as it goes, a long quiet included: a dictation leaves none out for it.
    expect(next.quiet).toBeUndefined();
    expect(await next.finish()).toMatchObject({ text: 'hello there' });
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('google');
  });

  test("three stops in a row give Google up for today's engine (when it is installed), saying why", async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    const { engine, hosts } = rig({ files });
    await install(engine);
    for (let stop = 0; stop < 3; stop += 1) {
      const turn = await engine.openTurn();
      (hosts.at(-1) as FakeGoogle).crash('it crashed (SIGSEGV)');
      await turn.push(new Float32Array(10)).catch(() => undefined);
    }
    const view = await engine.view();
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).not.toContain('SIGSEGV');
    expect(view.runtime?.detail).toContain('it stopped 3 times in a row');
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test('the stop COUNT is shared, as it always was: Google given up after three stops leaves the next engine ONE stop from being given up too', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine); // today's engine on disk
    files.held.set(NATIVE_ADDON.role, body(NATIVE_ADDON.text)); // and the native addon beside it
    const { engine, hosts, voices } = rig({ files, native: true, pick: { current: 'google' } });
    await install(engine); // Google, picked, installs and runs
    for (let stop = 0; stop < 3; stop += 1) {
      const turn = await engine.openTurn();
      (hosts.at(-1) as FakeGoogle).crash('it crashed (SIGSEGV)');
      await turn.push(new Float32Array(10)).catch(() => undefined);
    }
    // Google is given up; the fast native engine takes over, and its line does not blame it for Google's stops.
    const open = await engine.openTurn(); // loads the native engine; no call has been answered yet, so nothing has cleared the count
    const native = await engine.view();
    expect(native.runtime).toMatchObject({ kind: 'native' });
    expect(native.runtime?.sentence).not.toContain('stopped');
    // ONE native stop gives it up as well (the count was not reset when Google was given up): the built-in engine runs.
    for (const voice of voices) if (!voice.terminated) voice.crash('it crashed (SIGBUS)');
    const after = await engine.view();
    expect(after.runtime).toMatchObject({ kind: 'wasm' });
    expect(after.runtime?.sentence).not.toContain('stopped');
    expect(after.runtime?.detail).toContain('it crashed (SIGBUS)');
    open.cancel();
  });

  test('V-B38 RED→GREEN: a stuck turn that is cancelled ends its child at once, and the next turn is served by a new one with no wait', async () => {
    const stuck = { on: true };
    const { engine, hosts } = rig({
      script: {
        onCall: request => {
          if (request.kind === 'finish' && stuck.on) stuck.on = false;
        },
      },
    });
    await install(engine);
    const turn = await engine.openTurn();
    const first = hosts.at(-1) as FakeGoogle;
    // A finish that never returns.
    (first as { call: unknown }).call = async () => await new Promise(() => undefined);
    const waiting = turn.finish();
    waiting.catch(() => undefined);
    await Promise.resolve();
    turn.cancel();
    await Promise.resolve();
    const next = await Promise.race([
      engine.openTurn(),
      new Promise<'waited'>(resolve => setTimeout(() => resolve('waited'), 50)),
    ]);
    expect(next).not.toBe('waited');
    expect(first.terminated).toBe(true);
    expect(hosts.at(-1)).not.toBe(first);
  });
});

describe("today's engines, when they run: a turn is the take decoded at its end", () => {
  test('on the built-in engine a turn shows interim words and finishes with the whole take decoded', async () => {
    const { engine } = rig({ google: 'none' });
    await install(engine);
    const turn = await engine.openTurn();
    await turn.push(new Float32Array(20_000));
    expect(await turn.finish()).toMatchObject({ text: 'built in words' });
  });
});

describe('what the engine says and does at the edges', () => {
  test("a machine on today's engine that could run Google's is offered it, with what it would fetch", async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    const { engine } = rig({ files });
    const view = await engine.view();
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.upgradeBytes).toBeGreaterThan(MODEL.bytes);
  });

  test('after the child stopped, the sentence says so and that it starts again at the next use', async () => {
    const { engine, hosts } = rig();
    await install(engine);
    const turn = await engine.openTurn();
    (hosts.at(-1) as FakeGoogle).crash('it crashed (SIGSEGV)');
    await turn.push(new Float32Array(10)).catch(() => undefined);
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('google');
    expect(view.runtime?.sentence).not.toContain('SIGSEGV');
    expect(view.runtime?.sentence).toContain('starts again the next time');
    expect(view.runtime?.detail).toContain('it crashed (SIGSEGV)');
  });

  test('a library saved at its size but changed since is not even probed: it is deleted and Install says it is not the pinned file', async () => {
    const files = new Files();
    files.held.set(
      GOOGLE_LIB_ROLE,
      LIB.map(byte => byte ^ 1),
    );
    const { engine, hosts } = rig({ files });
    const view = await install(engine);
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
    expect(hosts).toHaveLength(0); // nothing that is not the pinned file is ever loaded
  });

  test("a turn on today's engine that is given up while it decodes ends that engine's thread, and the next use starts a new one", async () => {
    const { engine, voices } = rig({ google: 'none' });
    await install(engine);
    const turn = await engine.openTurn();
    const voice = voices.at(-1) as FakeVoice;
    (voice as { call: unknown }).call = async () => await new Promise(() => undefined);
    const finishing = turn.finish();
    finishing.catch(() => undefined);
    await Promise.resolve();
    turn.cancel();
    await Bun.sleep(5);
    expect(voice.terminated).toBe(true);
  });

  test('Google files that are saved on a build that cannot start the child are not loaded: speech is not installed', async () => {
    const files = new Files();
    await install(rig({ files }).engine);
    const { engine } = rig({ files, noStart: true });
    await expect(engine.openTurn()).rejects.toMatchObject({ code: 'not_ready' });
  });

  test('an engine unloaded while its library is still starting answers "not ready" and keeps nothing of that start', async () => {
    let release: () => void = () => undefined;
    const script: Script = {};
    const { engine, hosts } = rig({ script });
    await install(engine);
    await engine.unload();
    script.loadGate = new Promise<void>(resolve => {
      release = resolve;
    });
    const pending = engine.openTurn();
    pending.catch(() => undefined);
    await Bun.sleep(10);
    await engine.unload(); // the person removed it, or it was idle
    release();
    await expect(pending).rejects.toMatchObject({ code: 'not_ready' });
    expect((await engine.view()).loaded).toBe(false);
    expect(hosts.at(-1)?.terminated).toBe(true);
  });
});

describe('six faults of the first review, each stays inside its own turn, engine or install', () => {
  test('a flush that fails ends the child: the next chat is served by a new one and never hears the first chat', async () => {
    let failFinish = false;
    const { engine, hosts } = rig({
      script: {
        onCall: request => {
          if (request.kind === 'finish' && failFinish) {
            failFinish = false;
            throw new Error('the flush failed');
          }
        },
      },
    });
    await install(engine);
    failFinish = true;
    const first = await engine.openTurn();
    await first.push(new Float32Array(1_600));
    await expect(first.finish()).rejects.toThrow('the flush failed');
    expect(hosts.at(-1)?.terminated).toBe(true);
    const host = hosts.at(-1);
    const second = await engine.openTurn();
    expect(hosts.at(-1)).not.toBe(host);
    expect(await second.finish()).toMatchObject({ text: 'hello there' });
  });

  test('a Google-only install given up after three stops is failed with its reason, and Install fetches the built-in engine instead of Google again', async () => {
    const { engine, hosts, requested } = rig();
    await install(engine);
    for (let stop = 0; stop < 3; stop += 1) {
      const turn = await engine.openTurn().catch(() => undefined);
      (hosts.at(-1) as FakeGoogle).crash('it crashed (SIGSEGV)');
      await turn?.push(new Float32Array(10)).catch(() => undefined);
    }
    const stranded = VoiceEngineViewSchema.parse(await engine.view());
    expect(stranded.state).toBe('failed');
    expect(stranded.failure?.sentence).not.toContain('SIGSEGV');
    expect(stranded.failure?.sentence).toContain('Try again');
    expect(stranded.failure?.detail).toContain('it stopped 3 times in a row');
    const started = hosts.length;
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.detail).toContain('it stopped 3 times in a row');
    expect(hosts).toHaveLength(started); // Google was not started again
    expect(requested.some(url => url.includes('encoder'))).toBe(true);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test("a later Install, with today's engine carrying speech, is the remedy that tries Google again", async () => {
    const { engine, hosts } = rig();
    await install(engine);
    for (let stop = 0; stop < 3; stop += 1) {
      const turn = await engine.openTurn().catch(() => undefined);
      (hosts.at(-1) as FakeGoogle).crash('it crashed (SIGSEGV)');
      await turn?.push(new Float32Array(10)).catch(() => undefined);
    }
    await install(engine);
    expect((await install(engine)).runtime?.kind).toBe('google');
  });

  test('a wheel that is not the pinned one, offered to a machine that already speaks, leaves that engine ready and says what happened', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    const { engine } = rig({ files, tamper: 'mediapipe.whl' });
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(view.failure).toBeUndefined();
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(said(view.runtime)).toContain('is not the file this version expects');
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test('V-U2-r2 RED→GREEN: a follow-on disk failure on the native installer does not gate out the engine that already works', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    files.freeFirst.push(10 ** 12); // room for Google's files, which then fail their check...
    files.free = 1; // ...and none for the native addon Install would otherwise go on to fetch
    const { engine, requested } = rig({ files, native: true, pick: { current: 'google' }, tamper: 'mediapipe.whl' });
    const view = await install(engine);
    expect(view.failure).toBeUndefined();
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(said(view.runtime)).toContain('is not the file this version expects');
    expect(requested.some(url => url === NATIVE_ADDON.url)).toBe(false); // nothing more was fetched
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test('a child that cannot even be started does not leave the voice-detection worker behind', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    await install(rig({ files }).engine);
    const { engine, voices, hosts } = rig({ files, spawnFails: true });
    expect((await engine.detectSpeech(new Float32Array(16_000))).length).toBe(1); // today's engine carries on
    expect(hosts).toHaveLength(0);
    expect(voices[0]?.terminated).toBe(true); // the one started for Google's attempt
    expect((await engine.view()).runtime?.detail).toContain('spawn failed');
  });
});

describe('V-U2-r3 RED→GREEN: the engine that works stays ready, with the Google reason said', () => {
  test('a Google library that will not load at startup, on a machine with a native build and a full disk, leaves the installed WebAssembly engine ready', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    files.freeFirst.push(10 ** 12); // room for Google's library, which then fails its probe...
    files.free = 1; // ...and none for the native addon the install would otherwise go on to fetch
    const { engine, requested } = rig({
      files,
      native: true,
      pick: { current: 'google' },
      script: { probeFails: 'libEGL.so.1: cannot open shared object file' },
    });
    const view = await install(engine);
    expect(view.failure).toBeUndefined();
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.detail).toContain('libEGL.so.1: cannot open shared object file');
    expect(requested).not.toContain(NATIVE_ADDON.url);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test('three chats opened together through the engine never hold Google at once, and never hear each other', async () => {
    const heard = new Map<number, string>();
    let current = 0;
    let holders = 0;
    let most = 0;
    const { engine } = rig({
      script: {
        onCall: request => {
          if (request.kind === 'push') current += request.samples.length;
        },
      },
    });
    await install(engine);
    current = 0; // what the install's own proof pushed is not a chat's
    const chat = async (size: number): Promise<void> => {
      const turn = await engine.openTurn();
      holders += 1;
      most = Math.max(most, holders);
      await turn.push(new Float32Array(size));
      holders -= 1;
      heard.set(size, (await turn.finish()).text);
    };
    const first = await engine.openTurn();
    const second = chat(1);
    const third = chat(2);
    await Promise.resolve();
    await first.finish();
    const fourth = chat(3);
    await Promise.all([second, third, fourth]);
    expect(most).toBe(1);
    expect(current).toBe(6);
    expect([...heard.keys()].sort()).toEqual([1, 2, 3]);
  });
});

describe('V-U2-r4 RED→GREEN: the advertised native upgrade fetches native, not Google again', () => {
  test('after a failed Google probe, Install (the native offer) requests the native addon and not the Google wheel again, keeps WebAssembly ready, and keeps the reason', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    const { engine, requested } = rig({
      files,
      native: true,
      pick: { current: 'google' },
      script: { probeFails: 'libEGL.so.1: cannot open shared object file' },
    });
    const first = await install(engine);
    expect(first.runtime).toMatchObject({ kind: 'wasm' });
    expect(first.runtime?.upgradeBytes).toBeGreaterThan(0); // the offer: "Switch to the fast engine"
    expect(requested.filter(url => url === LIBRARY.wheel.url)).toHaveLength(1);
    expect(requested).not.toContain(NATIVE_ADDON.url);
    const second = await install(engine); // the button
    expect(requested.filter(url => url === LIBRARY.wheel.url)).toHaveLength(1); // Google is not downloaded again
    expect(requested).toContain(NATIVE_ADDON.url); // native was selected
    expect(second.state).toBe('ready');
    expect(second.failure).toBeUndefined();
    expect(second.runtime).toMatchObject({ kind: 'wasm' }); // the scripted native engine does not start: WebAssembly is kept
    expect(second.runtime?.detail).toContain('The fast native engine could not start');
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });
});

/** The real voice admission handler, over the real engine: whether a new voice session is let in. */
async function admits(engine: SpeechEngine): Promise<boolean> {
  const accept = voiceStreamAccept({
    engine,
    codecs: fakeCodecs(),
    clock: fixedClock(),
    send: () => undefined,
    resolveFerret: async reference => reference,
    fleetUseGranted: () => true,
    audit: async () => undefined,
    log: { info: () => undefined },
  });
  const call = {
    request: {},
    params: new Map(),
    credential: { kind: 'authenticated', tokenClass: 'device', principal: { kind: 'device', holder: 'phone' } },
  };
  return await accept(call as never).then(
    () => true,
    () => false,
  );
}

describe('V-U2-r6 RED→GREEN: an Install that fails while an installed engine still loads never ends failed', () => {
  test("a second Install (the native offer) on a full disk keeps WebAssembly ready and voice admitted, with Google's reason and the disk's shown", async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    const { engine } = rig({
      files,
      native: true,
      pick: { current: 'google' },
      script: { probeFails: 'libEGL.so.1: cannot open shared object file' },
    });
    expect((await install(engine)).state).toBe('ready');
    files.free = 1; // no room for the native addon
    const second = await install(engine); // "Switch to the fast engine"
    expect(second.failure).toBeUndefined();
    expect(second.state).toBe('ready');
    expect(second.runtime).toMatchObject({ kind: 'wasm' });
    expect(second.runtime?.detail).toContain('libEGL.so.1: cannot open shared object file');
    expect(second.runtime?.sentence).toContain('The last Install did not finish');
    expect(await admits(engine)).toBe(true);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  const POINTS: readonly {
    readonly step: string;
    readonly options: Parameters<typeof rig>[0];
    readonly free?: number;
    readonly shown: string;
  }[] = [
    {
      step: 'Google: the wheel will not download',
      options: { notFound: 'mediapipe.whl' },
      shown: 'could not be downloaded',
    },
    {
      step: 'Google: the wheel is not the pinned one',
      options: { tamper: 'mediapipe.whl' },
      shown: 'this version expects',
    },
    {
      step: 'Google: the library will not load (probe)',
      options: { script: { probeFails: 'no libEGL' } },
      shown: 'no libEGL',
    },
    { step: 'Google: the model will not download', options: { notFound: MODEL.url }, shown: 'could not be downloaded' },
    { step: 'Google: the model is not the pinned one', options: { tamper: MODEL.url }, shown: 'this version expects' },
    { step: 'Google: the disk is full', options: {}, free: 1, shown: 'disk' },
    {
      step: 'Google: the model will not load (proof)',
      options: { script: { loadFails: 'bad model' } },
      shown: 'bad model',
    },
    {
      step: 'native: the addon will not load (probe)',
      options: { google: 'none', native: true },
      shown: 'not used here',
    },
    { step: 'native: the disk check', options: { google: 'none', native: true }, free: 1, shown: 'disk' },
    {
      step: 'native: the addon will not download',
      options: { google: 'none', native: true, notFound: NATIVE_ADDON.url },
      shown: 'could not be downloaded',
    },
    {
      step: 'native: the addon is not the pinned one',
      options: { google: 'none', native: true, tamper: NATIVE_ADDON.url },
      shown: 'this version expects',
    },
  ];

  test.each(POINTS)(
    '$step: the installed WebAssembly engine stays ready, voice is admitted, the reason is shown',
    async point => {
      const files = new Files();
      await install(rig({ files, google: 'none' }).engine);
      files.free = point.free;
      const { engine } = rig({ ...point.options, files });
      for (let click = 0; click < 2; click += 1) {
        const view = await install(engine);
        expect(view.failure).toBeUndefined();
        expect(view.state).toBe('ready');
        expect(await admits(engine)).toBe(true);
        expect(said(view.runtime).toLowerCase()).toContain(point.shown.toLowerCase());
      }
      expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
    },
  );
});

describe('V-U2-r7 RED→GREEN: saved files are not a working engine, so a failed first Install keeps its real failure on every retry', () => {
  test.each([{ code: 'load_failed', options: { wasmLoadFails: 'worker would not start' } }] as const)(
    'a first WebAssembly Install that fails  stays failed with it and voice stays refused, on each retry',
    async ({ code, options }) => {
      const files = new Files(); // an empty model store: no Google, no native, nothing installed yet
      const { engine } = rig({ ...options, files, google: 'none' });
      for (let click = 0; click < 3; click += 1) {
        const view = await install(engine);
        expect(files.has(SPEECH[0]?.role ?? '')).toBe(true); // every file is saved, which is exactly what must not read as a working engine
        expect(view.state).toBe('failed');
        expect(view.failure?.code).toBe(code);
        // The line says what to do; what the engine itself said waits behind the (i).
        expect(view.failure?.sentence).toContain('Try again');
        expect(view.failure?.sentence).not.toContain('worker would not start');
        expect(view.failure?.detail).toContain('worker would not start');
        expect(view.runtime).toBeUndefined();
        expect(await admits(engine)).toBe(false);
      }
    },
  );
});

/** Whether a turn can really be opened on this engine right now (the engine loads, whatever it says). */
async function opens(engine: SpeechEngine): Promise<boolean> {
  return await engine.openTurn().then(
    turn => {
      turn.cancel();
      return true;
    },
    () => false,
  );
}

/**
 * THE INVARIANT of an Install, written once: voice admission (the real handler) accepts IF AND ONLY IF a turn can actually open. An
 * engine counts as working because it LOADED, never because its files exist; a view that says ready for an engine that will not load
 * lets a voice session in that then fails, and a view that says failed for an engine that loads shuts out a working one.
 */
async function expectAdmissionIffTurnOpens(engine: SpeechEngine, where: string): Promise<boolean> {
  const admitted = await admits(engine);
  const opened = await opens(engine);
  expect({ where, admitted }).toEqual({ where, admitted: opened });
  return admitted;
}

describe('V-U2-r8 RED→GREEN: an Install ends ready only on an engine that loaded, at every failure point', () => {
  type Opts = NonNullable<Parameters<typeof rig>[0]>;
  type Machine = 'google' | 'native';
  const WORKER_FAILS = 'worker would not start';
  interface Fault {
    readonly step: string;
    /** Fixed when the engine is built (the machine's own parts). */
    readonly build?: Opts;
    readonly apply: (options: Opts, files: Files) => void;
  }
  const GOOGLE_FAULTS: readonly Fault[] = [
    {
      step: 'Google: the library will not load (probe)',
      apply: o => {
        o.script = { probeFails: 'no libEGL' };
      },
    },
    {
      step: 'Google: the wheel will not download',
      apply: o => {
        o.notFound = 'mediapipe.whl';
      },
    },
    {
      step: 'Google: the wheel is not the pinned one',
      apply: o => {
        o.tamper = 'mediapipe.whl';
      },
    },
    {
      step: 'Google: the model will not download',
      apply: o => {
        o.notFound = MODEL.url;
      },
    },
    {
      step: 'Google: the model is not the pinned one',
      apply: o => {
        o.tamper = MODEL.url;
      },
    },
    {
      step: 'Google: the disk is full',
      apply: (_o, files) => {
        files.free = 1;
      },
    },
    {
      step: 'Google: the model will not load (proof)',
      apply: o => {
        o.script = { loadFails: 'bad model' };
      },
    },
  ];
  const NATIVE_FAULTS: readonly Fault[] = [
    { step: 'native: the addon will not load (probe)', apply: () => undefined },
    {
      step: 'native: the disk check',
      apply: (_o, files) => {
        files.free = 1;
      },
    },
    {
      step: 'native: the addon will not download',
      apply: o => {
        o.notFound = NATIVE_ADDON.url;
      },
    },
    {
      step: 'native: the addon is not the pinned one',
      apply: o => {
        o.tamper = NATIVE_ADDON.url;
      },
    },
  ];
  const WASM_FAULTS: readonly { readonly step: string; readonly apply: (options: Opts) => void }[] = [
    { step: 'WebAssembly works', apply: () => undefined },
    {
      step: 'WebAssembly: load_failed',
      apply: o => {
        o.wasmLoadFails = WORKER_FAILS;
      },
    },
  ];
  /** What stood before the Install: nothing, a working engine, or every file saved by an Install that then failed its proof. */
  const PRIORS = ['nothing', 'a ready engine', 'saved files that never loaded'] as const;

  const ROWS = (['google', 'native'] as const satisfies readonly Machine[]).flatMap(machine =>
    (machine === 'google' ? GOOGLE_FAULTS : NATIVE_FAULTS).flatMap(fault =>
      WASM_FAULTS.flatMap(wasm =>
        PRIORS.filter(prior => prior !== 'a ready engine' || wasm.step === 'WebAssembly works').map(prior => ({
          name: `${machine} machine, ${fault.step}, ${wasm.step}, after ${prior}`,
          machine,
          fault,
          wasm,
          prior,
        })),
      ),
    ),
  );

  test.each(ROWS)('$name: admission accepts iff a turn opens, on every click', async row => {
    const files = new Files();
    const shape: Opts = row.machine === 'native' ? { google: 'none', native: true } : {};
    if (row.prior === 'a ready engine') await install(rig({ files, google: 'none' }).engine);
    const options: Opts = { files, ...shape, ...row.fault.build };
    const { engine } = rig(options);
    if (row.prior === 'saved files that never loaded') {
      options.wasmLoadFails = WORKER_FAILS;
      if (row.machine === 'google') options.script = { probeFails: 'no libEGL' };
      expect((await install(engine)).state).toBe('failed');
      expect(files.has(SPEECH[0]?.role ?? '')).toBe(true);
      options.wasmLoadFails = undefined;
      options.script = undefined;
    }
    row.fault.apply(options, files);
    row.wasm.apply(options);
    for (let click = 1; click <= 2; click += 1) {
      const view = await install(engine);
      const admitted = await expectAdmissionIffTurnOpens(engine, `click ${click}`);
      expect(view.state === 'ready').toBe(admitted);
      if (row.prior === 'a ready engine') expect(admitted).toBe(true);
      if (row.prior !== 'a ready engine' && row.wasm.step !== 'WebAssembly works') expect(admitted).toBe(false);
      if (!admitted) expect(view.failure?.code).toBeDefined();
    }
  });

  test.each([
    {
      code: 'load_failed',
      set: (o: Opts) => {
        o.wasmLoadFails = WORKER_FAILS;
      },
    },
  ] as const)(
    "Sol's case: Google's library cannot load and WebAssembly cannot ($code): every click keeps that real code and refuses voice",
    async ({ code, set }) => {
      const files = new Files();
      const options: Opts = { files, script: { probeFails: 'no libEGL' } };
      set(options);
      const { engine } = rig(options);
      for (let click = 1; click <= 3; click += 1) {
        const view = await install(engine);
        expect(files.has(SPEECH[0]?.role ?? '')).toBe(true);
        expect(view.state).toBe('failed');
        expect(view.failure?.code).toBe(code);
        expect(await admits(engine)).toBe(false);
        expect(await opens(engine)).toBe(false);
      }
    },
  );

  test("saved WebAssembly files that load are ready even when a Google step then fails, with Google's reason said", async () => {
    const files = new Files();
    const options: Opts = { files, script: { probeFails: 'no libEGL' }, wasmLoadFails: WORKER_FAILS };
    const { engine } = rig(options);
    const first = await install(engine);
    expect(first.state).toBe('failed');
    // Nothing works: every reason is kept behind the (i), Google's and the built-in engine's own.
    expect(first.failure?.detail).toContain('no libEGL');
    expect(first.failure?.detail).toContain(WORKER_FAILS);
    expect(first.failure?.sentence).not.toContain('libEGL');
    options.wasmLoadFails = undefined;
    options.script = undefined;
    options.notFound = 'mediapipe.whl';
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(view.runtime?.sentence).toContain('The last Install did not finish');
    expect(await expectAdmissionIffTurnOpens(engine, 'healed')).toBe(true);
  });
});

describe('U3 Google, small: a second pinned model on the same engine, picked by the person and nobody else', () => {
  const SMALL_PATH = `/state/voice/models/test/${GOOGLE_SMALL_MODEL_ROLE}`;
  const LARGE_PATH = `/state/voice/models/test/${GOOGLE_MODEL_ROLE}`;
  const loadsOf = (calls: readonly GoogleCall[]) => calls.flatMap(call => (call.kind === 'load' ? [call.model] : []));
  const turn = async (engine: SpeechEngine) => {
    const open = await engine.openTurn();
    await open.push(new Float32Array(1600));
    const heard = await open.finish();
    open.cancel();
    return heard.text;
  };

  test('the small model is pinned in ONE place: the published release by URL, size and SHA-256, on a declared host', () => {
    expect(GOOGLE_SMALL_MODEL).toEqual({
      role: 'parakeet-small.litertlm',
      label: expect.any(String),
      url: 'https://github.com/kirinnee/litert-torch/releases/download/parakeet-tdt-110m-litertlm-v1/parakeet-tdt-ctc-110m-5s-i8-stateful.litertlm',
      bytes: 116_006_768,
      sha256: 'ff6946306e5425e2525421abd30b134563047683c3972f0c3fec33da6fb8bd89',
    });
    // Its own file name (the library reads the format from the `.litertlm`), so both models can sit on disk.
    expect(GOOGLE_SMALL_MODEL.role).not.toBe(GOOGLE_MODEL_ROLE);
    expect(GOOGLE_SMALL_MODEL.role).toMatch(/\.litertlm$/u);
    // GitHub's release download and the host it hands the file to are declared; nothing else was added for it.
    expect(ENGINE_HOSTS).toContain('github.com');
    expect(ENGINE_HOSTS).toContain('release-assets.githubusercontent.com');
    expect(GOOGLE_CHOICES['google-small'].description).toContain('116 MB');
    // To choose by: words only. The measured numbers (and where) are behind the (i), still complete.
    for (const choice of Object.values(GOOGLE_CHOICES))
      expect(choice.description).not.toMatch(/\d+(\.\d+)?% |measured|MiB/u);
    expect(GOOGLE_CHOICES.google.measured).toContain('12.6% word errors');
    expect(GOOGLE_CHOICES['google-small'].measured).toContain('27.9% word errors');
    expect(GOOGLE_CHOICES['google-small'].measured).toContain('440 MiB');
    // The CC-BY-4.0 credit travels with each option; the small one says it is an unofficial build.
    for (const choice of Object.values(GOOGLE_CHOICES)) expect(choice.credit).toMatch(/NVIDIA.*CC-BY-4\.0/u);
    expect(GOOGLE_CHOICES['google-small'].credit).toContain('unofficial build: not from Google or NVIDIA');
  });

  test('DEFAULT UNCHANGED, fresh install: nothing picked means the larger model, and the small one is never fetched', async () => {
    for (const pick of [undefined, { current: undefined }, { current: 'google' as const }]) {
      const { engine, requested, googleCalls, files } = rig({ small: true, ...(pick === undefined ? {} : { pick }) });
      const view = await install(engine);
      expect(view.state).toBe('ready');
      expect(requested).toContain(MODEL.url);
      expect(requested).not.toContain(SMALL.url);
      expect(files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(false);
      expect(loadsOf(googleCalls).every(path => path === LARGE_PATH)).toBe(true);
      expect(view.choice?.selected).toBe('google');
      expect(view.label).toContain('0.6B');
    }
  });

  test('DEFAULT UNCHANGED, existing install: the larger model that is installed stays ready and chosen, with nothing downloaded', async () => {
    const files = new Files();
    await install(rig({ files }).engine); // installed by a build that had no small model
    const { engine, requested, googleCalls } = rig({ files, small: true, pick: { current: undefined } });
    const view = VoiceEngineViewSchema.parse(await engine.view());
    expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
    expect(view.choice?.selected).toBe('google');
    expect(await expectAdmissionIffTurnOpens(engine, 'existing install')).toBe(true);
    expect(await turn(engine)).toBe('hello there');
    expect(requested).toEqual([]);
    expect(loadsOf(googleCalls)).toEqual([LARGE_PATH]);
  });

  test('a build with no small model, or a pick of it that no build can honour, runs the larger one', async () => {
    const { engine, requested } = rig({ pick: { current: 'google-small' } }); // `small` absent
    const view = await install(engine);
    expect(view.choice).toBeUndefined();
    expect(view.label).toContain('0.6B');
    expect(requested).not.toContain(SMALL.url);
  });

  test('choosing small downloads exactly that URL (and the shared library once), proves it loads, and runs the small model through the same Google path', async () => {
    const { engine, files, requested, googleCalls, hosts } = rig({ small: true, pick: { current: 'google-small' } });
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(requested.filter(url => url === SMALL.url)).toEqual([SMALL.url]);
    expect(requested).not.toContain(MODEL.url);
    expect(requested.indexOf(SMALL.url)).toBeGreaterThan(requested.indexOf(LIBRARY.wheel.url));
    expect(googleCalls.map(call => call.kind).slice(0, 2)).toEqual(['probe', 'load']); // the library is probed before the model is fetched
    expect(files.held.get(GOOGLE_SMALL_MODEL_ROLE)).toEqual(body(SMALL.text));
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
    expect(loadsOf(googleCalls)).toEqual([SMALL_PATH]);
    expect(view.runtime).toMatchObject({ kind: 'google' });
    expect(view.label).toContain('110M');
    expect(view.sizeBytes).toBe(view.doneBytes);
    expect(hosts.length).toBeGreaterThan(0);
    expect(await turn(engine)).toBe('hello there'); // the same turn scheduler and transcriber path
  });

  test.each([
    { why: 'a wrong size', serve: body('forged!!') },
    { why: 'the right size and the wrong bytes', serve: body(SMALL.text.replace(/.$/u, '?')) },
  ])(
    'choosing small refuses $why: nothing is written, nothing is handed to the transcriber, and the failure says so',
    async ({ serve }) => {
      const files = new Files();
      const { engine, googleCalls } = rig({
        files,
        small: true,
        pick: { current: 'google-small' },
        serve: { match: GOOGLE_SMALL_MODEL_ROLE, bytes: serve },
      });
      const view = await install(engine);
      expect(view.state).toBe('failed');
      expect(view.failure?.code).toBe('hash_mismatch');
      expect(files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(false);
      expect(loadsOf(googleCalls)).toEqual([]);
      expect(await expectAdmissionIffTurnOpens(engine, 'refused download')).toBe(false);
    },
  );

  test.each([
    { why: 'a different size', change: (bytes: Uint8Array) => bytes.slice(0, bytes.byteLength - 1) },
    {
      why: 'the same size and other bytes',
      change: (bytes: Uint8Array) => Uint8Array.from(bytes, (value, index) => (index === 0 ? value ^ 1 : value)),
    },
  ])(
    'a small model file changed on disk ($why) is refused at the next load, deleted, and never handed to the transcriber',
    async ({ change }) => {
      const files = new Files();
      const { engine, googleCalls } = rig({ files, small: true, pick: { current: 'google-small' } });
      expect((await install(engine)).state).toBe('ready');
      googleCalls.length = 0;
      files.held.set(GOOGLE_SMALL_MODEL_ROLE, change(files.held.get(GOOGLE_SMALL_MODEL_ROLE) as Uint8Array));
      expect(await opens(engine)).toBe(false);
      expect(loadsOf(googleCalls)).toEqual([]); // the child was never given the path
      expect(files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(false); // deleted, so the next Install fetches it again
      expect(files.reads).toContain(GOOGLE_SMALL_MODEL_ROLE); // it was read back and hashed, not trusted by its size
      expect((await engine.view()).state).not.toBe('ready');
    },
  );

  test('the larger model is hashed again before every load too', async () => {
    const files = new Files();
    const { engine, googleCalls } = rig({ files, small: true });
    await install(engine);
    googleCalls.length = 0;
    files.held.set(
      GOOGLE_MODEL_ROLE,
      Uint8Array.from(files.held.get(GOOGLE_MODEL_ROLE) as Uint8Array, v => v ^ 1),
    );
    expect(await opens(engine)).toBe(false);
    expect(loadsOf(googleCalls)).toEqual([]);
  });

  test('switching small to large and back keeps readiness honest: admission accepts if and only if a turn opens', async () => {
    const files = new Files();
    const pick: { current: GoogleChoice | undefined } = { current: undefined };
    const { engine, googleCalls, hosts, requested } = rig({ files, small: true, pick });
    expect((await install(engine)).state).toBe('ready'); // the larger model, installed
    expect(await expectAdmissionIffTurnOpens(engine, 'large')).toBe(true);
    expect(await turn(engine)).toBe('hello there');

    // Picking small before it is installed: not ready (nothing else is installed to carry speech), and no session is let in.
    pick.current = 'google-small';
    const unready = VoiceEngineViewSchema.parse(await engine.view());
    expect(unready.state).toBe('not_installed');
    expect(unready.choice?.selected).toBe('google-small');
    expect(await expectAdmissionIffTurnOpens(engine, 'small chosen, not installed')).toBe(false);
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(true); // the larger model is kept: switching back costs no download

    const ready = await install(engine);
    expect(ready.state).toBe('ready');
    googleCalls.length = 0;
    expect(await expectAdmissionIffTurnOpens(engine, 'small installed')).toBe(true);
    expect(await turn(engine)).toBe('hello there');
    expect(loadsOf(googleCalls)).toEqual([SMALL_PATH]); // the running engine was swapped, not left on the larger model
    expect(hosts.some(host => host.terminated)).toBe(true);

    pick.current = 'google'; // back: no download, ready at once
    const before = requested.length;
    expect(VoiceEngineViewSchema.parse(await engine.view())).toMatchObject({
      state: 'ready',
      label: expect.stringContaining('0.6B'),
    });
    googleCalls.length = 0;
    expect(await expectAdmissionIffTurnOpens(engine, 'back to large')).toBe(true);
    expect(await turn(engine)).toBe('hello there');
    expect(loadsOf(googleCalls)).toEqual([LARGE_PATH]);
    expect(requested.length).toBe(before);
  });

  test('a turn that is open keeps the engine it began on: the swap waits for it to end', async () => {
    const files = new Files();
    const pick: { current: GoogleChoice | undefined } = { current: undefined };
    const { engine, googleCalls } = rig({ files, small: true, pick });
    await install(engine);
    pick.current = 'google-small';
    await install(engine);
    pick.current = 'google';
    googleCalls.length = 0;
    const open = await engine.openTurn(); // loads the larger model
    pick.current = 'google-small';
    expect(await open.push(new Float32Array(1600))).toBe('hello'); // still served by the engine it began on
    expect((await open.finish()).text).toBe('hello there');
    open.cancel();
    expect(loadsOf(googleCalls)).toEqual([LARGE_PATH]);
    expect(await turn(engine)).toBe('hello there');
    expect(loadsOf(googleCalls)).toEqual([LARGE_PATH, SMALL_PATH]);
  });

  test('what went wrong with one model is not said about the other: a small model that would not load does not hold the larger one back', async () => {
    const files = new Files();
    const pick: { current: GoogleChoice | undefined } = { current: undefined };
    const options = { files, small: true, pick } as const;
    await install(rig(options).engine);
    pick.current = 'google-small';
    await install(rig(options).engine);
    const { engine } = rig({ ...options, script: { loadFails: 'bad small model' } });
    expect(await opens(engine)).toBe(false);
    expect((await engine.view()).state).not.toBe('ready');
    pick.current = 'google';
    const view = await engine.view();
    expect(view.state).toBe('ready');
    expect(view.failure).toBeUndefined();
  });

  test('the choice is offered with one plain line each, on a machine that can run Google; never on one that cannot', async () => {
    const { engine } = rig({ small: true });
    const view = VoiceEngineViewSchema.parse(await engine.view());
    expect(view.choice?.options.map(option => option.id)).toEqual(['google', 'google-small']);
    expect(view.choice?.options.map(option => option.sizeBytes)).toEqual([MODEL.bytes, SMALL.bytes]);
    for (const option of view.choice?.options ?? []) {
      expect(option.description).not.toContain('measured');
      expect(option.measured).toContain('measured on the build machine');
    }
    const none = rig({ small: true, google: { target: undefined } });
    expect((await none.engine.view()).choice).toBeUndefined();
  });

  test('Remove deletes both models', async () => {
    const files = new Files();
    const pick: { current: GoogleChoice | undefined } = { current: undefined };
    await install(rig({ files, small: true, pick }).engine);
    pick.current = 'google-small';
    const { engine } = rig({ files, small: true, pick });
    await install(engine);
    expect(files.has(GOOGLE_MODEL_ROLE) && files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(true);
    await engine.remove();
    expect(files.has(GOOGLE_MODEL_ROLE) || files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(false);
  });

  /** A disk that tells a test when it is being read or written, so the pick can move at an exact await of a load or an Install. */
  class WatchedFiles extends Files {
    onSize: (() => void) | undefined;
    onWrite: ((role: string) => void) | undefined;
    override async size(file: { role: string }) {
      this.onSize?.();
      return await super.size(file);
    }
    override async put(file: EngineFile, chunks: AsyncIterable<Uint8Array>) {
      await super.put(file, chunks);
      this.onWrite?.(file.role);
    }
  }
  const both = async (files: Files, pick: { current: GoogleChoice | undefined }) => {
    pick.current = undefined;
    await install(rig({ files, small: true, pick }).engine);
    pick.current = 'google-small';
    await install(rig({ files, small: true, pick }).engine);
  };
  const until = async (done: () => boolean) => {
    for (let waited = 0; waited < 500 && !done(); waited += 1) await Bun.sleep(2);
    expect(done()).toBe(true);
  };

  describe('U3-r1 RED→GREEN: one file set per captured choice, at every await of a load', () => {
    test.each(Array.from({ length: 12 }, (_, index) => index + 1))(
      'the pick flips at disk read %i of a load of a CORRUPT larger model: the child is never given a path that was not verified in that load',
      async flipAt => {
        const files = new WatchedFiles();
        const pick: { current: GoogleChoice | undefined } = { current: undefined };
        await both(files, pick);
        pick.current = 'google';
        files.held.set(
          GOOGLE_MODEL_ROLE,
          Uint8Array.from(files.held.get(GOOGLE_MODEL_ROLE) as Uint8Array, v => v ^ 1),
        );
        const { engine, googleCalls } = rig({ files, small: true, pick });
        let reads = 0;
        files.onSize = () => {
          reads += 1;
          if (reads === flipAt) pick.current = 'google-small';
        };
        files.reads.length = 0;
        await opens(engine);
        // The corrupt file is never handed over, whichever model the load was for.
        expect(loadsOf(googleCalls)).not.toContain(LARGE_PATH);
        // Whatever WAS handed over was read back and hashed in that same load.
        for (const path of loadsOf(googleCalls)) expect(files.reads).toContain(path.split('/').pop() as string);
        expect(files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(true); // the other model's file is never the one deleted
      },
    );

    test('an Install stays on the choice it began with: its download, its proof and its load are that model, whatever the pick does meanwhile', async () => {
      const files = new WatchedFiles();
      const pick: { current: GoogleChoice | undefined } = { current: 'google' };
      files.onWrite = role => {
        if (role === GOOGLE_LIB_ROLE) pick.current = 'google-small'; // the person moves the pick during the download
      };
      const { engine, requested, googleCalls } = rig({ files, small: true, pick });
      await engine.install();
      await engine.settled();
      expect(requested).toContain(MODEL.url);
      expect(requested).not.toContain(SMALL.url);
      expect(files.has(GOOGLE_MODEL_ROLE) && !files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(true);
      expect(loadsOf(googleCalls)).toEqual([LARGE_PATH]); // the proof loaded and decoded the model that was downloaded
      pick.current = 'google';
      expect(VoiceEngineViewSchema.parse(await engine.view()).state).toBe('ready');
      expect(await expectAdmissionIffTurnOpens(engine, 'the Install finished on large')).toBe(true);
    });
  });

  describe('U3-r1 RED→GREEN: an Install never cuts off an open turn', () => {
    test('a turn open on large with audio pushed, small selected and Installed: the turn finishes its final decode, and the swap follows it', async () => {
      const files = new Files();
      const pick: { current: GoogleChoice | undefined } = { current: undefined };
      await install(rig({ files, small: true, pick }).engine); // large only
      const { engine, hosts, googleCalls, requested } = rig({ files, small: true, pick });
      const open = await engine.openTurn();
      expect(await open.push(new Float32Array(1600))).toBe('hello');
      pick.current = 'google-small';
      await engine.install();
      await until(() => files.has(GOOGLE_SMALL_MODEL_ROLE)); // the new model is fetched while the turn runs
      await Bun.sleep(10);
      expect(requested).toContain(SMALL.url);
      expect(hosts[0]?.terminated).toBe(false); // the host holding the turn is still up
      expect((await engine.view()).state).toBe('installing'); // the proof waits for the turn
      expect((await open.finish()).text).toBe('hello there'); // the final decode was not cut off
      open.cancel();
      await engine.settled();
      expect(VoiceEngineViewSchema.parse(await engine.view())).toMatchObject({
        state: 'ready',
        label: expect.stringContaining('110M'),
      });
      expect(hosts[0]?.terminated).toBe(true); // swapped only after the turn released it
      expect(loadsOf(googleCalls)).toEqual([LARGE_PATH, SMALL_PATH]);
      expect(await turn(engine)).toBe('hello there');
    });

    test('a second chat that queued for the line is served before the swap, and no turn is ever lost to it', async () => {
      const files = new Files();
      const pick: { current: GoogleChoice | undefined } = { current: undefined };
      await install(rig({ files, small: true, pick }).engine);
      const { engine, hosts } = rig({ files, small: true, pick });
      const first = await engine.openTurn();
      pick.current = 'google-small';
      await engine.install();
      await until(() => files.has(GOOGLE_SMALL_MODEL_ROLE));
      const second = engine.openTurn().then(async queued => {
        const heard = (await queued.finish()).text;
        queued.cancel();
        return heard;
      });
      await Bun.sleep(5);
      await first.finish();
      first.cancel();
      expect(await second).toBe('hello there');
      await engine.settled();
      expect(hosts[0]?.terminated).toBe(true);
      expect((await engine.view()).state).toBe('ready');
    });
  });

  describe('U3-r1 RED→GREEN: a model that will not load never deletes the proven shared library', () => {
    test('small fails to load and the built-in engine cannot be fetched: switching back to large still opens a turn', async () => {
      const files = new Files();
      const pick: { current: GoogleChoice | undefined } = { current: undefined };
      await install(rig({ files, small: true, pick }).engine); // large works
      pick.current = 'google-small';
      const { engine } = rig({
        files,
        small: true,
        pick,
        notFound: 'huggingface.co', // the built-in engine's files cannot be fetched
        script: {
          onCall: request => {
            if (request.kind === 'load' && request.model === SMALL_PATH) throw new Error('bad small model');
          },
        },
      });
      expect((await install(engine)).state).toBe('failed');
      expect(files.has(GOOGLE_SMALL_MODEL_ROLE)).toBe(false); // the model that would not load is gone
      expect(files.has(GOOGLE_LIB_ROLE)).toBe(true); // the library that proved itself is kept
      pick.current = 'google';
      expect(VoiceEngineViewSchema.parse(await engine.view()).state).toBe('ready');
      expect(await expectAdmissionIffTurnOpens(engine, 'back on large')).toBe(true);
      expect(await turn(engine)).toBe('hello there');
    });
  });
});

describe("Google's engine is asked to free its model before its thread ends (measured: about 1.3 GB stayed in the voice process per load)", () => {
  /** What each child was asked, and whether its thread was already ended when it was. */
  const watched = () => {
    const log: string[] = [];
    const script: Script = { onCall: request => void log.push(request.kind) };
    const built = rig({ script });
    const start = built.hosts.push.bind(built.hosts);
    built.hosts.push = host => {
      const end = host.terminate.bind(host);
      host.terminate = async () => {
        if (!host.terminated) log.push('ended');
        await end();
      };
      return start(host);
    };
    return { ...built, log };
  };

  test('after the proof of an Install, and at every later unload', async () => {
    const { engine, log } = watched();
    await install(engine);
    expect(log).toEqual(['probe', 'ended', 'load', 'push', 'finish', 'release', 'ended']);
    log.length = 0;
    await engine.transcribe(new Float32Array(1600));
    await engine.unload();
    expect(log).toEqual(['load', 'push', 'finish', 'release', 'ended']);
  });

  test('Remove too, before the files go', async () => {
    const { engine, files, log } = watched();
    await install(engine);
    await engine.transcribe(new Float32Array(1600));
    log.length = 0;
    await engine.remove();
    expect(log).toEqual(['release', 'ended']);
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
  });

  test('an engine unloaded while its library was still starting frees what that start loaded', async () => {
    let open = (): void => undefined;
    const files = new Files();
    await install(rig({ files }).engine);
    const { engine, googleCalls, hosts } = rig({
      files,
      script: { loadGate: new Promise<void>(resolve => (open = resolve)) },
    });
    const use = engine.transcribe(new Float32Array(1600)).catch((error: unknown) => error);
    await Bun.sleep(10); // the load is out, waiting on the library
    await engine.unload();
    open();
    expect(await use).toBeInstanceOf(VoiceEngineError);
    expect(googleCalls.map(call => call.kind)).toEqual(['load', 'release']);
    expect(hosts[0]?.terminated).toBe(true);
  });

  test('a child that refuses to free is still ended, and the next use loads a new one', async () => {
    const files = new Files();
    await install(rig({ files }).engine);
    const { engine, hosts } = rig({
      files,
      script: {
        onCall: request => {
          if (request.kind === 'release') throw new Error('it would not close');
        },
      },
    });
    await engine.transcribe(new Float32Array(1600));
    await engine.unload();
    expect(hosts[0]?.terminated).toBe(true);
    expect((await engine.transcribe(new Float32Array(1600))).text).toBe('hello there');
    expect(hosts).toHaveLength(2);
  });

  test('a stuck turn is not asked: its child is ended at once', async () => {
    const files = new Files();
    await install(rig({ files }).engine);
    const { engine, googleCalls, hosts } = rig({ files });
    const turn = await engine.openTurn();
    const stuck = hosts[0] as FakeGoogle;
    stuck.call = async request => {
      googleCalls.push(request);
      return await new Promise(() => undefined);
    };
    void turn.push(new Float32Array(1600));
    turn.cancel();
    expect(stuck.terminated).toBe(true);
    expect(googleCalls.map(call => call.kind)).toEqual(['load', 'push']);
  });
});

describe('the fast engine first: with nothing picked, a machine that has a native build never fetches Google', () => {
  const machine = { native: true, nativeRuns: true, small: true } as const;

  test('a fresh Install asks for the native engine only, and nothing on the page offers Google', async () => {
    const { engine, requested, googleCalls } = rig(machine);
    const before = VoiceEngineViewSchema.parse(await engine.view());
    expect(before.label).not.toContain('Google');
    expect(before.choice).toBeUndefined();
    const first = VoiceEngineViewSchema.parse(await engine.install());
    expect(first).toMatchObject({ state: 'installing', sizeBytes: before.sizeBytes });
    expect(first.label).not.toContain('Google');
    await engine.settled();
    const view = VoiceEngineViewSchema.parse(await engine.view());
    expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
    expect(view.runtime?.upgradeBytes).toBeUndefined(); // no "Switch to the fast engine": it is the one that runs
    expect(view.choice).toBeUndefined();
    expect(googleCalls).toEqual([]);
    expect(requested).not.toContain(LIBRARY.wheel.url);
    expect(requested).not.toContain(MODEL.url);
  });

  test('an Install pressed again on that machine still fetches nothing of Google', async () => {
    const { engine, requested } = rig(machine);
    await install(engine);
    requested.length = 0;
    expect((await install(engine)).runtime?.kind).toBe('native');
    expect(requested).toEqual([]);
  });

  test.each(['google', 'google-small'] as const)('a pick of %s is what Install then fetches and runs', async pick => {
    const { engine, requested } = rig({ ...machine, pick: { current: pick } });
    const view = await install(engine);
    expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'google' }, choice: { selected: pick } });
    expect(requested).toContain(pick === 'google' ? MODEL.url : SMALL.url);
    expect(requested).not.toContain(NATIVE_ADDON.url);
  });

  test('picked later, on a machine that already runs the native engine: it is offered, and Install brings it', async () => {
    const files = new Files();
    const pick: { current: GoogleChoice | undefined } = { current: undefined };
    const { engine } = rig({ ...machine, files, pick });
    await install(engine);
    pick.current = 'google';
    const offered = VoiceEngineViewSchema.parse(await engine.view());
    expect(offered).toMatchObject({ runtime: { kind: 'native' }, choice: { selected: 'google' } });
    expect(offered.runtime?.upgradeBytes).toBeGreaterThan(MODEL.bytes);
    expect((await install(engine)).runtime?.kind).toBe('google');
  });

  test('a home that already has Google and never picked keeps it: ready, chosen, nothing fetched, after a restart and an Install', async () => {
    const files = new Files();
    await install(rig({ files, small: true }).engine); // the build before this one: Google first
    const { engine, requested } = rig({ ...machine, files });
    expect(VoiceEngineViewSchema.parse(await engine.view())).toMatchObject({
      state: 'ready',
      runtime: { kind: 'google' },
      choice: { selected: 'google' },
    });
    expect((await install(engine)).runtime?.kind).toBe('google');
    expect(requested).toEqual([]);
  });

  test('a machine with no native build of ours keeps Google first', async () => {
    const { engine, requested } = rig({ small: true });
    expect((await install(engine)).runtime?.kind).toBe('google');
    expect(requested).toContain(LIBRARY.wheel.url);
  });

  test('a home on the built-in engine is offered the native one, not Google', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    const { engine, requested } = rig({ ...machine, files });
    const view = VoiceEngineViewSchema.parse(await engine.view());
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.upgradeBytes).toBe(NATIVE_ADDON.bytes);
    expect((await install(engine)).runtime?.kind).toBe('native');
    expect(requested).toEqual([NATIVE_ADDON.url]);
  });
});

describe('an Install is registered before anything is read, and stays on the pick it was pressed with', () => {
  const machine = { native: true, nativeRuns: true, small: true } as const;

  test('Cancel in the same moment as the press stops it: nothing is fetched', async () => {
    const { engine, requested } = rig(machine);
    const pressed = engine.install();
    const view = await engine.cancelInstall();
    await pressed;
    await engine.settled();
    expect(view).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect(requested).toEqual([]);
  });

  test('the same on a machine whose engine works: every file stays, and it stays ready', async () => {
    const files = new Files();
    const { engine } = rig({ ...machine, files });
    await install(engine);
    const before = [...files.held.keys()].sort();
    const pressed = engine.install();
    const view = await engine.cancelInstall();
    await pressed;
    expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
    expect([...files.held.keys()].sort()).toEqual(before);
  });

  test('Remove in the same moment as the press is refused', async () => {
    const { engine } = rig(machine);
    const pressed = engine.install();
    await expect(engine.remove()).rejects.toMatchObject({ code: 'not_ready' });
    await pressed;
    await engine.settled();
    expect((await engine.view()).state).toBe('ready');
  });

  test('a pick made while the Install reads the disk waits for the next Install: this one stays native', async () => {
    const pick: { current: GoogleChoice | undefined } = { current: undefined };
    const files = new Files();
    const { engine, requested } = rig({ ...machine, files, pick });
    const size = files.size.bind(files);
    files.size = async file => {
      pick.current = 'google';
      return await size(file);
    };
    const pressed = await engine.install();
    expect(pressed.label).not.toContain('Google');
    await engine.settled();
    expect(requested).not.toContain(MODEL.url);
    expect(VoiceEngineViewSchema.parse(await engine.view())).toMatchObject({
      state: 'ready',
      runtime: { kind: 'native' },
      choice: { selected: 'google' },
    });
  });

  test('a pick that moves to the other Google model during the download: the size and the name stay those of what is fetched', async () => {
    const pick: { current: GoogleChoice | undefined } = { current: 'google' };
    const files = new Files();
    const { engine, requested } = rig({ ...machine, files, pick });
    const offered = await engine.view();
    const seen: { label: string; sizeBytes: number }[] = [];
    const put = files.put.bind(files);
    files.put = async (file, chunks) => {
      if (file.role === MODEL.role) {
        pick.current = 'google-small';
        const { label, sizeBytes } = await engine.view();
        seen.push({ label, sizeBytes });
      }
      await put(file, chunks);
    };
    await install(engine);
    expect(seen).toEqual([{ label: offered.label, sizeBytes: offered.sizeBytes }]);
    expect(requested).toContain(MODEL.url);
    expect(requested).not.toContain(SMALL.url);
  });
});

describe('an Install is judged and ended by what was pressed', () => {
  test('the pick moves to a model that is not here while the Install reads the disk: the engine that works is not deleted when the voice process stops', async () => {
    const files = new Files();
    const pick: { current: GoogleChoice | undefined } = { current: 'google' };
    await install(rig({ files, small: true, pick }).engine);
    const before = [...files.held.keys()].sort();
    const script: Script = {
      onCall: request => {
        if (request.kind === 'probe') throw new ChildStopped('The voice host stopped.');
      },
    };
    const { engine, requested } = rig({ files, small: true, pick, script });
    await engine.view();
    const size = files.size.bind(files);
    files.size = async file => {
      pick.current = 'google-small';
      return await size(file);
    };
    await engine.install();
    await engine.settled();
    expect([...files.held.keys()].sort()).toEqual(before);
    expect(requested).toEqual([]);
    files.size = size;
    pick.current = 'google';
    expect(await engine.view()).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
  });

  test.each(['probe', 'load'] as const)(
    'the other Google model is picked and the voice process stops at its %s: the model that works keeps its library',
    async step => {
      const files = new Files();
      await install(rig({ files, small: true }).engine);
      const pick: { current: GoogleChoice | undefined } = { current: 'google-small' };
      const script: Script = {
        onCall: request => {
          if (request.kind === step) throw new ChildStopped('The voice host stopped.');
        },
      };
      const { engine } = rig({ files, small: true, pick, script });
      await install(engine);
      expect(files.has(GOOGLE_LIB_ROLE)).toBe(true);
      expect(files.has(GOOGLE_MODEL_ROLE)).toBe(true);
      script.onCall = () => undefined;
      pick.current = 'google';
      expect(await engine.view()).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
      expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('hello there');
    },
  );

  test('Cancel during the last test of Google engine: cancelled, and what it saved is gone', async () => {
    const script: Script = {};
    const { engine, files } = rig({ native: true, nativeRuns: true, script, pick: { current: 'google' } });
    script.onCall = request => {
      if (request.kind === 'release') void engine.cancelInstall();
    };
    const view = await install(engine);
    expect(view).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect([...files.held.keys()]).toEqual([]);
  });

  test('Cancel during the last test of the native engine: the same', async () => {
    const { engine, files, speechCalls } = rig({ native: true, nativeRuns: true });
    const push = speechCalls.push.bind(speechCalls);
    speechCalls.push = call => {
      if (call.kind === 'release') void engine.cancelInstall();
      return push(call);
    };
    const view = await install(engine);
    expect(view).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect([...files.held.keys()]).toEqual([]);
  });
});

describe('two models are never held at once: a new load waits for the one that is being freed', () => {
  /** An installed, loaded Google engine whose free answers only when the test says so. */
  const freeing = async (after?: (wait: unknown, run: () => void) => () => void) => {
    const files = new Files();
    await install(rig({ files }).engine);
    const built = rig({ files, ...(after === undefined ? {} : { after }) });
    await built.engine.transcribe(new Float32Array(1600));
    const first = built.hosts[0] as FakeGoogle;
    const call = first.call.bind(first);
    let freed = (): void => undefined;
    const gate = new Promise<void>(resolve => (freed = resolve));
    first.call = async request => {
      if (request.kind === 'release') await gate;
      return await call(request);
    };
    return { ...built, first, freed: () => freed() };
  };

  test('a use during the free starts no second engine until the first one is gone', async () => {
    const { engine, hosts, first, freed } = await freeing();
    const ending = engine.unload();
    const next = engine.transcribe(new Float32Array(1600));
    await Bun.sleep(10);
    expect(hosts).toHaveLength(1);
    freed();
    await ending;
    expect((await next).text).toBe('hello there');
    expect(first.terminated).toBe(true);
    expect(hosts).toHaveLength(2);
  });

  test('a free that never answers holds the next use only until its limit', async () => {
    const waits: (() => void)[] = [];
    const { engine, hosts, first } = await freeing((_wait, run) => {
      waits.push(run);
      return () => undefined;
    });
    void engine.unload();
    const limit = waits.at(-1);
    const next = engine.transcribe(new Float32Array(1600));
    await Bun.sleep(10);
    expect(hosts).toHaveLength(1);
    limit?.();
    expect((await next).text).toBe('hello there');
    expect(first.terminated).toBe(true);
    expect(hosts).toHaveLength(2);
  });

  test('Remove during a free that is already running waits for it before the files go', async () => {
    const { engine, files, freed } = await freeing();
    const idle = engine.unload();
    const removing = engine.remove();
    await Bun.sleep(10);
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(true);
    freed();
    await idle;
    expect((await removing).state).toBe('not_installed');
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
  });

  /** An installed Google engine that is unloaded while its library is still starting. */
  const cutOff = async (after?: (wait: unknown, run: () => void) => () => void) => {
    const files = new Files();
    await install(rig({ files }).engine);
    let land = (): void => undefined;
    let fail = (_error: Error): void => undefined;
    const script: Script = {
      loadGate: new Promise<void>((resolve, reject) => {
        land = resolve;
        fail = reject;
      }),
    };
    const built = rig({ files, script, ...(after === undefined ? {} : { after }) });
    const use = built.engine.transcribe(new Float32Array(1600)).catch((error: unknown) => error);
    await Bun.sleep(10); // the load is out, waiting on the library
    return { ...built, use, script, land: () => land(), fail: (error: Error) => fail(error) };
  };

  test('an engine cut off while it was starting: the next one starts after it has landed, freed its model and ended', async () => {
    const { engine, hosts, googleCalls, use, land } = await cutOff();
    await engine.unload();
    const next = engine.transcribe(new Float32Array(1600));
    await Bun.sleep(10);
    expect(hosts).toHaveLength(1);
    land();
    expect(await use).toBeInstanceOf(VoiceEngineError);
    expect((await next).text).toBe('hello there');
    expect(googleCalls.slice(0, 3).map(call => call.kind)).toEqual(['load', 'release', 'load']);
    expect(hosts[0]?.terminated).toBe(true);
  });

  test('Remove while it was starting: the files go only after it has ended', async () => {
    const { engine, files, hosts, land } = await cutOff();
    const removing = engine.remove();
    await Bun.sleep(10);
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(true);
    land();
    await removing;
    expect(hosts[0]?.terminated).toBe(true);
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
  });

  test('a start that never lands holds the next use only until the limit', async () => {
    const waits: (() => void)[] = [];
    const { engine, hosts, script } = await cutOff((_wait, run) => {
      waits.push(run);
      return () => undefined;
    });
    void engine.unload();
    const limit = waits.at(-1);
    delete script.loadGate;
    const next = engine.transcribe(new Float32Array(1600));
    await Bun.sleep(10);
    expect(hosts).toHaveLength(1);
    limit?.();
    expect((await next).text).toBe('hello there');
    expect(hosts).toHaveLength(2);
  });

  test('a start that was given up and fails late does not cost the engine that has taken its place', async () => {
    const waits: (() => void)[] = [];
    const { engine, hosts, script, use, fail } = await cutOff((_wait, run) => {
      waits.push(run);
      return () => undefined;
    });
    void engine.unload();
    const limit = waits.at(-1);
    delete script.loadGate;
    const next = engine.transcribe(new Float32Array(1600));
    await Bun.sleep(10);
    limit?.();
    await next;
    fail(new Error('The speech engine could not load: no such symbol'));
    expect(await use).toMatchObject({ code: 'not_ready' });
    expect(await engine.view()).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
    await engine.unload();
    expect((await engine.transcribe(new Float32Array(1600))).text).toBe('hello there');
    expect(hosts).toHaveLength(3);
  });

  test('a child stuck in a call holds nobody: the next use loads at once', async () => {
    const files = new Files();
    await install(rig({ files }).engine);
    const { engine, hosts } = rig({ files });
    const turn = await engine.openTurn();
    const stuck = hosts[0] as FakeGoogle;
    stuck.call = async () => await new Promise(() => undefined);
    stuck.terminate = async () => await new Promise(() => undefined);
    void turn.push(new Float32Array(1600));
    turn.cancel();
    expect((await engine.transcribe(new Float32Array(1600))).text).toBe('hello there');
    expect(hosts).toHaveLength(2);
  });
});

describe('a call that opens loads the models early (warm), and never beside an engine that is ending, an Install or a Remove', () => {
  /** A Google engine whose free answers only when the test says so, being unloaded now; `most` is how many children stood open at a load. */
  const ending = async () => {
    const files = new Files();
    await install(rig({ files }).engine);
    const script: Script = {};
    const built = rig({ files, script });
    const most = { open: 0 };
    script.onCall = request => {
      if (request.kind === 'load') most.open = Math.max(most.open, built.hosts.filter(host => !host.terminated).length);
    };
    await built.engine.transcribe(new Float32Array(1600));
    const first = built.hosts[0] as FakeGoogle;
    const call = first.call.bind(first);
    let freed = (): void => undefined;
    const gate = new Promise<void>(resolve => (freed = resolve));
    first.call = async request => {
      if (request.kind === 'release') await gate;
      return await call(request);
    };
    const gone = built.engine.unload();
    const early = built.engine.warm().then(
      () => 'loaded',
      (error: VoiceEngineError) => error.code,
    );
    await Bun.sleep(10);
    return { ...built, most, gone, early, freed: () => freed() };
  };

  test('during a free: it waits for it, then loads once, and the call after it finds the engine loaded', async () => {
    const { engine, hosts, most, gone, early, freed } = await ending();
    expect(hosts).toHaveLength(1);
    freed();
    await gone;
    expect(await early).toBe('loaded');
    expect((await engine.view()).loaded).toBe(true);
    await engine.transcribe(new Float32Array(1600));
    expect(hosts).toHaveLength(2);
    expect(most.open).toBe(1);
  });

  test('an Install pressed while it waits for that free: it is refused, and only the Install loads', async () => {
    const { engine, hosts, most, early, freed } = await ending();
    const pressed = engine.install();
    freed();
    expect(await early).toBe('not_ready');
    await pressed;
    await engine.settled();
    expect(await engine.view()).toMatchObject({ state: 'ready', loaded: false });
    expect(hosts).toHaveLength(3); // the one that ended, the library test, the last test
    expect(most.open).toBe(1);
  });

  test('a Remove pressed while it waits for that free: it is refused, nothing loads, and the files go', async () => {
    const { engine, files, hosts, early, freed } = await ending();
    const removing = engine.remove();
    freed();
    expect(await early).toBe('not_ready');
    expect((await removing).state).toBe('not_installed');
    expect(hosts).toHaveLength(1);
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
  });

  test('an Install pressed while a Remove runs begins after it: everything is fetched again, and it ends ready', async () => {
    const files = new Files();
    await install(rig({ files }).engine);
    const { engine, requested } = rig({ files });
    const remove = files.remove.bind(files);
    let letGo = (): void => undefined;
    const held = new Promise<void>(resolve => (letGo = resolve));
    files.remove = async file => {
      await held;
      await remove(file);
    };
    const removing = engine.remove();
    const pressed = engine.install();
    await Bun.sleep(10);
    expect(requested).toEqual([]);
    letGo();
    await removing;
    await pressed;
    await engine.settled();
    expect(await engine.view()).toMatchObject({ state: 'ready', runtime: { kind: 'google' } });
    expect(requested).toContain(MODEL.url);
  });

  test.each([
    ['google', GOOGLE_MODEL_ROLE],
    ['google-small', GOOGLE_SMALL_MODEL_ROLE],
  ] as const)('the engine that is loaded is the one that was picked: %s', async (choice, role) => {
    const files = new Files();
    for (const current of ['google', 'google-small'] as const)
      await install(rig({ files, small: true, pick: { current } }).engine);
    const pick: { current: GoogleChoice | undefined } = { current: choice === 'google' ? 'google-small' : 'google' };
    const { engine, googleCalls } = rig({ native: true, nativeRuns: true, small: true, files, pick });
    await engine.warm();
    pick.current = choice;
    googleCalls.length = 0;
    await engine.warm();
    expect(googleCalls.filter(call => call.kind === 'load').map(call => call.model)).toEqual([files.pathOf({ role })]);
  });

  test('the fast engine, cut off while it loads early: it frees its models and ends before the next load begins', async () => {
    const files = new Files();
    await install(rig({ files, native: true, nativeRuns: true }).engine);
    let land = (): void => undefined;
    const gate = new Promise<void>(resolve => (land = resolve));
    const { engine, voices, speechCalls } = rig({ files, native: true, nativeRuns: true, voiceGate: () => gate });
    const early = engine.warm().catch((error: VoiceEngineError) => error.code);
    await Bun.sleep(10);
    await engine.unload();
    const next = engine.transcribe(new Float32Array(1600));
    await Bun.sleep(10);
    expect(voices).toHaveLength(1);
    land();
    expect(await early).toBe('not_ready');
    expect((await next).text).toBe('built in words');
    expect(voices.map(voice => voice.terminated)).toEqual([true, false]);
    expect(speechCalls.map(call => call.kind)).toEqual(['load', 'release', 'load', 'transcribe']);
  });
});
