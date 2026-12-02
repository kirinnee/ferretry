import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { VoiceEngineViewSchema } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { LOAD_HEADROOM_BYTES, SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { EnginePathsPort, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES, type SpeechCall } from '../../../daemon/lib/engine/protocol.ts';
import {
  GOOGLE_LIB_ROLE,
  GOOGLE_MODEL_ROLE,
  GOOGLE_TARGETS,
  GOOGLE_MODEL,
  type GoogleLibrary,
  type GoogleParts,
  googleTargetFor,
} from '../../../daemon/lib/google/catalog.ts';
import type { GoogleCall } from '../../../daemon/lib/google/protocol.ts';
import type { GoogleThread } from '../../../daemon/lib/google/turns.ts';
import { NATIVE_ADDON_ROLE } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { zip } from '../../support/daemon/zip.ts';
import { fixedClock } from '@ferretry/kernel/testing';
import { voiceStreamAccept } from '../../../daemon/lib/stream/accept.ts';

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
const NATIVE_ADDON = pin(NATIVE_ADDON_ROLE, 'the native addon');
const MODEL = pin(GOOGLE_MODEL_ROLE, 'the google model');
const SPEECH: readonly (EngineFile & { readonly text: string })[] = LOAD_ROLES.map(role => pin(role, `speech ${role}`));

const bodies = new Map<string, Uint8Array>([
  [LIBRARY.wheel.url, WHEEL],
  [MODEL.url, body(MODEL.text)],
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
  async write(file: { role: string }, bytes: Uint8Array) {
    this.held.set(file.role, bytes);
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
        if (this.script.probeFails !== undefined) throw new Error(this.script.probeFails);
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
  ) {}
  async call(request: SpeechCall) {
    this.calls.push(request);
    switch (request.kind) {
      case 'load':
        if (this.loadFails !== undefined) throw new Error(this.loadFails);
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 50, memoryMb: 10 };
      case 'transcribe':
        return { id: 1, ok: true as const, kind: 'transcribe' as const, text: 'built in words', decodeMs: 30 };
      case 'detect':
        return { id: 1, ok: true as const, kind: 'detect' as const, spans: [{ start: 0, end: 1 }] };
      default:
        throw new Error('not used here');
    }
  }
  async terminate() {
    this.terminated = true;
  }
  onEnd() {}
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
    /** The free memory the machine reports (nothing said by default). */
    memory?: number;
    /** The built-in engine's worker cannot load: it throws this. */
    wasmLoadFails?: string;
    /** A download whose address contains this answers 404. */
    notFound?: string;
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
      : { target: { key: 'test-x64', library: LIBRARY }, model: MODEL, platform: 'test-x64', ...options.google };
  const engine = new SpeechEngine({
    http: {
      request: async url => {
        requested.push(url);
        const bytes = bodies.get(url);
        if (bytes === undefined || (options.notFound !== undefined && url.includes(options.notFound)))
          return new Response('no', { status: 404 });
        if (options.tamper !== undefined && url.includes(options.tamper)) return new Response(Buffer.from('forged!!'));
        return new Response(Buffer.from(bytes));
      },
    },
    files,
    clock: { after: () => () => undefined },
    machine: () => 'Studio Mac',
    start: () => {
      const voice = new FakeVoice(speechCalls, options.wasmLoadFails);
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
    availableMemory: () => options.memory,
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
    expect(view.runtime?.sentence).toContain("Google's speech engine");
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

describe("Google cannot run here: today's engine runs, and the reason is said once", () => {
  test('an Intel Mac (no wheel for it): nothing of Google is fetched, and the sentence says why', async () => {
    const { engine, requested, logged } = rig({ google: { target: undefined, platform: 'darwin-x64' } });
    const view = await install(engine);
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).toContain('There is no Google speech engine for darwin-x64');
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
    expect(view.runtime?.sentence).toContain(
      "Google's speech engine could not start on Studio Mac (libEGL.so.1: cannot open shared object file)",
    );
    expect(requested).toContain(LIBRARY.wheel.url);
    expect(requested).not.toContain(MODEL.url);
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
    expect(logged.filter(line => line === 'voice.engine.google_unavailable')).toHaveLength(1);
    // Voice mode works: today's engine decodes.
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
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
    expect(view.runtime?.sentence).toContain('the model is not a litertlm file');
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
    expect(after.runtime?.sentence).toContain('its saved files were not the pinned ones, so they were deleted');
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
      expect(after.runtime?.sentence).toContain('its saved files were not the pinned ones, so they were deleted');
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
    expect(view.failure?.sentence).toContain("Google's speech engine could not start on Studio Mac");
    expect(view.failure?.sentence).toContain('Install again');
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
    expect(view.runtime?.sentence).toContain('it stopped 3 times in a row');
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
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
    expect(view.runtime?.sentence).toContain('stopped on Studio Mac: it crashed (SIGSEGV)');
    expect(view.runtime?.sentence).toContain('starts again the next time');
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
    expect(stranded.failure?.sentence).toContain('it stopped 3 times in a row');
    expect(stranded.failure?.sentence).toContain('Install again');
    const started = hosts.length;
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).toContain('it stopped 3 times in a row');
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
    expect(view.runtime?.sentence).toContain('is not the file this version expects');
    expect(files.has(GOOGLE_LIB_ROLE)).toBe(false);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test('V-U2-r2 RED→GREEN: a follow-on disk failure on the native installer does not gate out the engine that already works', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    files.freeFirst.push(10 ** 12); // room for Google's files, which then fail their check...
    files.free = 1; // ...and none for the native addon Install would otherwise go on to fetch
    const { engine, requested } = rig({ files, native: true, tamper: 'mediapipe.whl' });
    const view = await install(engine);
    expect(view.failure).toBeUndefined();
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).toContain('is not the file this version expects');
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
    expect((await engine.view()).runtime?.sentence).toContain('spawn failed');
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
      script: { probeFails: 'libEGL.so.1: cannot open shared object file' },
    });
    const view = await install(engine);
    expect(view.failure).toBeUndefined();
    expect(view.state).toBe('ready');
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).toContain('libEGL.so.1: cannot open shared object file');
    expect(requested).not.toContain(NATIVE_ADDON.url);
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });

  test('a wrong-size Google model with free memory between the two plans is rejected first, and WebAssembly loads rather than no_memory', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    expect((await install(rig({ files }).engine)).runtime?.kind).toBe('google');
    // This build pins a larger model than the one saved: the saved file is the wrong size, and Google's plan asks for more memory.
    const larger = { ...MODEL, bytes: MODEL.bytes + 4_000_000_000 };
    const builtInNeed = LOAD_HEADROOM_BYTES + SPEECH.reduce((sum, file) => sum + file.bytes, 0);
    const memory = builtInNeed; // enough for the built-in engine, not for Google's plan
    const { engine, speechCalls } = rig({ files, memory, google: { model: larger } });
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
    expect(speechCalls.some(call => call.kind === 'load')).toBe(true);
    const view = await engine.view();
    expect(view.runtime).toMatchObject({ kind: 'wasm' });
    expect(view.runtime?.sentence).toContain('its saved files were not the pinned ones, so they were deleted');
    expect(files.has(GOOGLE_MODEL_ROLE)).toBe(false);
  });

  test('the built-in engine is still asked for its memory once Google has been given up: too little is no_memory', async () => {
    const files = new Files();
    await install(rig({ files, google: 'none' }).engine);
    expect((await install(rig({ files }).engine)).runtime?.kind).toBe('google');
    files.held.set(GOOGLE_MODEL_ROLE, body('cut short'));
    const { engine } = rig({ files, memory: 1 });
    await expect(engine.transcribe(new Float32Array(16_000))).rejects.toMatchObject({ code: 'no_memory' });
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
    expect(second.runtime?.sentence).toContain('The fast native engine could not start');
    expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
  });
});

// A Google model larger than the built-in plan, so that the memory that carries WebAssembly is not enough for Google.
const BIG_MODEL = pin(GOOGLE_MODEL_ROLE, `the google model, larger than the built-in plan ${'x'.repeat(400)}`);
bodies.set(BIG_MODEL.url, body(BIG_MODEL.text));
const NEED_MEMORY = LOAD_HEADROOM_BYTES + SPEECH.reduce((sum, file) => sum + file.bytes, 0);

/** The real voice admission handler, over the real engine: whether a new voice session is let in. */
async function admits(engine: SpeechEngine): Promise<boolean> {
  const accept = voiceStreamAccept({
    engine,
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
      script: { probeFails: 'libEGL.so.1: cannot open shared object file' },
    });
    expect((await install(engine)).state).toBe('ready');
    files.free = 1; // no room for the native addon
    const second = await install(engine); // "Switch to the fast engine"
    expect(second.failure).toBeUndefined();
    expect(second.state).toBe('ready');
    expect(second.runtime).toMatchObject({ kind: 'wasm' });
    expect(second.runtime?.sentence).toContain('libEGL.so.1: cannot open shared object file');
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
      step: 'Google: not enough memory (proof)',
      options: { memory: NEED_MEMORY, google: { model: BIG_MODEL } },
      shown: 'memory',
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
        const sentence = (view.runtime?.sentence ?? '').toLowerCase();
        expect(sentence).toContain(point.shown.toLowerCase());
      }
      expect((await engine.transcribe(new Float32Array(16_000))).text).toBe('built in words');
    },
  );
});

describe('V-U2-r7 RED→GREEN: saved files are not a working engine, so a failed first Install keeps its real failure on every retry', () => {
  test.each([
    { code: 'no_memory', options: { memory: 1 } },
    { code: 'load_failed', options: { wasmLoadFails: 'worker would not start' } },
  ] as const)(
    'a first WebAssembly Install that fails  stays failed with it and voice stays refused, on each retry',
    async ({ code, options }) => {
      const files = new Files(); // an empty model store: no Google, no native, nothing installed yet
      const { engine } = rig({ ...options, files, google: 'none' });
      for (let click = 0; click < 3; click += 1) {
        const view = await install(engine);
        expect(files.has(SPEECH[0]?.role ?? '')).toBe(true); // every file is saved, which is exactly what must not read as a working engine
        expect(view.state).toBe('failed');
        expect(view.failure?.code).toBe(code);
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
    {
      step: 'Google: not enough memory (proof)',
      build: { google: { model: BIG_MODEL } },
      apply: o => {
        o.memory = NEED_MEMORY;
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
      step: 'WebAssembly: no_memory',
      apply: o => {
        o.memory = 1;
      },
    },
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
      code: 'no_memory',
      set: (o: Opts) => {
        o.memory = 1;
      },
    },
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
    expect((await install(engine)).state).toBe('failed');
    options.wasmLoadFails = undefined;
    options.script = undefined;
    options.notFound = 'mediapipe.whl';
    const view = await install(engine);
    expect(view.state).toBe('ready');
    expect(view.runtime?.sentence).toContain('The last Install did not finish');
    expect(await expectAdmissionIffTurnOpens(engine, 'healed')).toBe(true);
  });
});
