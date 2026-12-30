import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { type SpokenLanguage, VoiceEngineViewSchema, type VoiceMachineEngine } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { EnginePathsPort, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES, type SpeechCall } from '../../../daemon/lib/engine/protocol.ts';
import {
  GOOGLE_LIB_ROLE,
  GOOGLE_MODEL_ROLE,
  GOOGLE_SMALL_MODEL_ROLE,
  type GoogleParts,
} from '../../../daemon/lib/google/catalog.ts';
import { NATIVE_ADDON_ROLE } from '../../../daemon/lib/native/catalog.ts';
import type { SpeechKind } from '../../../daemon/lib/native/install.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * TINYASR INSIDE THE MACHINE'S SPEECH ENGINE, against small files and a scripted thread: who gets it, who keeps what they have, what is fetched and
 * what never by itself, and what happens when it will not run. The library itself is heard in `tiny-library.test.ts`.
 */

const body = (text: string): Uint8Array => new TextEncoder().encode(text);
const pin = (role: string, text: string): EngineFile & { readonly text: string } => ({
  role,
  label: role,
  url: `https://huggingface.co/x/${role}`,
  bytes: body(text).byteLength,
  sha256: createHash('sha256').update(body(text)).digest('hex'),
  text,
});
const SPEECH = LOAD_ROLES.map(role => pin(role, `the big model's ${role}, a long file`));
const ADDON = pin(NATIVE_ADDON_ROLE, 'the native library');
const LIBRARY = pin('libtinyasr.so', 'our own build');
const EN = pin('tiny-en-ru-uk.tzf.gz', 'the light model for three languages');
const DE = pin('tiny-fr-de.tzf.gz', 'the light model for two');
const ES = pin('tiny-en-es-it-pt.tzf.gz', 'the light model for the south');
const FINDER = pin('tiny-silero.onnx.gz', 'the voice finder');
const GOOGLE_LIB = pin(GOOGLE_LIB_ROLE, 'the google library');
const GOOGLE_MODEL = pin(GOOGLE_MODEL_ROLE, 'the google model');
const GOOGLE_SMALL = pin(GOOGLE_SMALL_MODEL_ROLE, 'the small google model');
const PINS = [...SPEECH, ADDON, EN, DE, ES, FINDER, GOOGLE_LIB, GOOGLE_MODEL, GOOGLE_SMALL];
const VAD = SPEECH.filter(file => file.role === 'vad' || file.role === 'ort-wasm');
const sizeOf = (files: readonly EngineFile[]): number => files.reduce((sum, file) => sum + file.bytes, 0);
const NATIVE_FILES = [...SPEECH.filter(file => file.role !== 'sherpa-wasm'), ADDON];

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>();
  readonly puts: string[] = [];
  async identity() {
    return undefined;
  }
  pathOf(file: { role: string }) {
    return `/models/${file.role}`;
  }
  async freeBytes() {
    return undefined;
  }
  async size(file: { role: string }) {
    return this.held.get(file.role)?.byteLength;
  }
  async read(file: { role: string }) {
    return this.held.get(file.role)?.slice();
  }
  async verify(wanted: readonly EngineFile[]) {
    return verifyHeld(this.held, wanted);
  }
  async put(file: EngineFile, chunks: AsyncIterable<Uint8Array>) {
    this.puts.push(file.role);
    await putHeld(this.held, file, chunks);
  }
  async remove(file: { role: string }) {
    this.held.delete(file.role);
  }
  hold(files: readonly (EngineFile & { readonly text: string })[]) {
    for (const file of files) this.held.set(file.role, body(file.text));
  }
}

interface Script {
  /** TinyASR's library will not start: it throws this. */
  probeFails?: string;
  /** TinyASR's model will not load: it throws this, read at each load. */
  loadFails?: () => Error | undefined;
  packFails?: string;
  decode?: Promise<void>;
}
class Thread implements SpeechThread {
  readonly calls: SpeechCall[] = [];
  terminated = false;
  private readonly ended: ((stopped?: string) => void)[] = [];
  constructor(
    readonly kind: SpeechKind,
    private readonly script: Script,
  ) {}
  async call(request: SpeechCall) {
    this.calls.push(request);
    switch (request.kind) {
      case 'probe-tiny':
        if (this.script.probeFails !== undefined) throw new Error(this.script.probeFails);
        return { id: 1, ok: true as const, kind: 'probe-tiny' as const };
      case 'probe':
        return { id: 1, ok: true as const, kind: 'probe' as const, version: '1' };
      case 'load': {
        const failure = request.engine === 'tiny' ? this.script.loadFails?.() : undefined;
        if (failure instanceof ChildStopped) this.crash(failure.message);
        if (failure !== undefined) throw failure;
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 90, memoryMb: 140 };
      }
      case 'pack':
        if (this.script.packFails !== undefined) throw new Error(this.script.packFails);
        return { id: 1, ok: true as const, kind: 'pack' as const };
      case 'transcribe':
        await this.script.decode;
        return { id: 1, ok: true as const, kind: 'transcribe' as const, text: `by ${this.kind}`, decodeMs: 20 };
      case 'detect':
        return { id: 1, ok: true as const, kind: 'detect' as const, spans: [] };
      case 'release':
        return { id: 1, ok: true as const, kind: 'release' as const };
      default:
        throw new Error('not used here');
    }
  }
  async terminate() {
    this.terminated = true;
  }
  onEnd(listener: (stopped?: string) => void) {
    this.ended.push(listener);
  }
  crash(sentence: string) {
    this.terminated = true;
    for (const listener of this.ended) listener(sentence);
  }
}

function rig(
  options: {
    has?: readonly (EngineFile & { readonly text: string })[];
    pick?: VoiceMachineEngine;
    script?: Script;
    /** No build of the native library for this machine. */
    noNative?: boolean;
    google?: boolean;
    /** No build of TinyASR's library for this machine. */
    noLibrary?: boolean;
    noTiny?: boolean;
    companion?: boolean;
    /** Nobody chose: TinyASR (as here by default) or what it was before. */
    byDefault?: boolean;
  } = {},
) {
  const files = new Files();
  files.hold(options.has ?? []);
  const requested: string[] = [];
  const threads: Thread[] = [];
  const logged: string[] = [];
  const after = { times: 0 };
  const pick: { current: VoiceMachineEngine | undefined } = { current: options.pick };
  const engine = new SpeechEngine({
    http: {
      request: async url => {
        const found = PINS.find(file => file.url === url);
        requested.push(found?.role ?? url);
        return found === undefined ? new Response('no', { status: 404 }) : new Response(Buffer.from(body(found.text)));
      },
    },
    files,
    clock: { after: () => () => undefined },
    machine: () => 'Studio Mac',
    start: kind => {
      const thread = new Thread(kind, options.script ?? {});
      threads.push(thread);
      return thread;
    },
    startGoogle: () => {
      throw new Error('the google engine is not started here');
    },
    choice: () => pick.current,
    afterInstall: () => void (after.times += 1),
    log: { info: m => void logged.push(m), warn: m => void logged.push(m) },
    catalog: SPEECH,
    ...(options.noTiny === true
      ? {}
      : {
          tiny: {
            library: options.noLibrary === true ? undefined : LIBRARY,
            byDefault: options.byDefault ?? true,
            models: { packs: { 'en-ru-uk': EN, 'en-es-it-pt': ES, 'fr-de': DE }, finder: FINDER },
            read: async function* () {
              yield body(LIBRARY.text);
            },
            threads: () => 2,
          },
        }),
    ...(options.noNative === true
      ? {}
      : { native: { target: { key: 'test-x64', files: [ADDON] }, threads: () => 4, platform: 'test-x64' } }),
    ...(options.google === true
      ? {
          google: {
            target: { key: 'test-x64', library: GOOGLE_LIB },
            model: GOOGLE_MODEL,
            small: { model: GOOGLE_SMALL },
            platform: 'test-x64',
          } as unknown as GoogleParts,
        }
      : {}),
    ...(options.companion === true
      ? {
          companion: () => ({
            model: { label: 'speaker model', bytes: 40 } as EngineFile,
            notice: 'MIT',
            bytesOnDisk: async () => 10,
          }),
        }
      : {}),
  } as ConstructorParameters<typeof SpeechEngine>[0]);
  const view = async (language?: SpokenLanguage) => VoiceEngineViewSchema.parse(await engine.view(language));
  const install = async (language?: SpokenLanguage) => {
    await engine.install(language);
    await engine.settled();
    return await view(language);
  };
  const tinyLoads = () => threads.filter(t => t.calls.some(c => c.kind === 'load' && c.engine === 'tiny'));
  return { engine, files, requested, threads, logged, pick, after, view, install, tinyLoads };
}
const SOUND = new Float32Array(1600);

describe('a machine with nothing on it, and nobody chose', () => {
  test('what listens for "stop" and tells the voice apart is fetched after an Install of TinyASR too, and not after one that failed', async () => {
    const r = rig();
    expect((await r.install('en')).runtime?.kind).toBe('tiny');
    expect(r.after.times).toBe(1);
    const failed = rig({ script: { probeFails: 'the library will not start' } });
    await failed.install('en');
    expect(failed.after.times).toBe(0);
  });

  test('offers TinyASR with the size of what it really brings, and Install brings that and nothing of the big model', async () => {
    const r = rig();
    const plan = [EN, FINDER, ...VAD, ADDON];
    const before = await r.view('en');
    expect(before).toMatchObject({ state: 'not_installed', sizeBytes: sizeOf(plan), doneBytes: 0 });
    expect(before.label).toBe('TinyASR (English, Russian, Ukrainian) with Silero voice detection');
    expect(before.lighter).toBeUndefined();
    const after = await r.install('en');
    expect(after).toMatchObject({ state: 'ready', runtime: { kind: 'tiny', threads: 2 } });
    expect(after.runtime?.upgradeBytes).toBeUndefined();
    expect(r.requested.toSorted()).toEqual(plan.map(file => file.role).toSorted());
    expect(r.files.puts[0]).toBe(LIBRARY.role);
    // Its library was tried alone before a byte of a model was asked for.
    expect(r.threads[0]?.calls.map(call => call.kind)).toEqual(['probe-tiny']);
    expect(r.threads[0]?.terminated).toBe(true);
  });

  test('its words are asked for in the language of the caller, on a thread that was told the pins of its files', async () => {
    const r = rig();
    await r.install('uk');
    expect((await r.engine.transcribe(SOUND, 'uk')).text).toBe('by tiny');
    const [loaded] = r.tinyLoads().slice(-1);
    expect(loaded?.calls[0]).toMatchObject({
      kind: 'load',
      engine: 'tiny',
      library: `/models/${LIBRARY.role}`,
      threads: 2,
      pack: {
        languages: ['en', 'ru', 'uk'],
        model: { path: `/models/${EN.role}`, bytes: EN.bytes, sha256: EN.sha256 },
        finder: { sha256: FINDER.sha256 },
      },
    });
    expect(loaded?.calls.at(-1)).toMatchObject({ kind: 'transcribe', language: 'uk' });
  });

  test('a caller that names no language is an older page: it is heard as English', async () => {
    const r = rig();
    expect((await r.install(undefined)).runtime?.kind).toBe('tiny');
    await r.engine.transcribe(SOUND);
    expect(r.threads.at(-1)?.calls.at(-1)).toMatchObject({ kind: 'transcribe', language: 'en' });
  });

  test('a language TinyASR does not have: the big model stays the one that is offered', async () => {
    const r = rig();
    expect(await r.view('other')).toMatchObject({ state: 'not_installed', sizeBytes: sizeOf(NATIVE_FILES) });
    expect((await r.install('other')).runtime?.kind).toBe('native');
    expect(r.requested).not.toContain(EN.role);
  });

  test('without a build of its library nothing of it is offered', async () => {
    for (const machine of [{ noLibrary: true }, { noTiny: true }] as const) {
      const r = rig(machine);
      const view = await r.install('en');
      expect(view.runtime?.kind).toBe('native');
      expect([view.lighter, view.choice]).toEqual([undefined, undefined]);
    }
  });

  test("the voice lock's model is part of the size, because the native library comes too", async () => {
    const r = rig({ companion: true });
    expect((await r.view('en')).sizeBytes).toBe(sizeOf([EN, FINDER, ...VAD, ADDON]) + 40);
  });
});

describe('a machine that has another engine, and nobody chose', () => {
  test('goes on with it, says what the lighter one would really download, and takes it only after a press', async () => {
    const r = rig({ has: NATIVE_FILES });
    const before = await r.view('en');
    expect(before).toMatchObject({
      state: 'ready',
      runtime: { kind: 'native' },
      lighter: { sizeBytes: EN.bytes + FINDER.bytes },
    });
    expect(before.runtime?.upgradeBytes).toBeUndefined();
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by native');
    expect(r.requested).toEqual([]);

    const after = await r.install('en');
    expect(after.runtime?.kind).toBe('tiny');
    expect(after.lighter).toBeUndefined();
    expect(r.requested.toSorted()).toEqual([EN.role, FINDER.role].toSorted());
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by tiny');
    // Nothing of the big model is deleted by itself.
    for (const file of NATIVE_FILES) expect(r.files.held.has(file.role)).toBe(true);
  });

  test('an older page, which does not say what is spoken, is still heard by the engine that hears every language', async () => {
    const r = rig({ has: NATIVE_FILES });
    await r.install('en');
    expect((await r.engine.transcribe(SOUND)).text).toBe('by native');
    expect((await r.view()).runtime?.kind).toBe('native');
  });

  test('a language TinyASR lacks: the line says so and offers nothing', async () => {
    const r = rig({ has: NATIVE_FILES });
    expect((await r.view('other')).lighter).toEqual({ noLanguage: true });
    await r.install('en');
    expect((await r.view('other')).runtime?.kind).toBe('native');
    expect((await r.engine.transcribe(SOUND, 'other')).text).toBe('by native');
  });

  test('on the slow engine it is the way to a fast one', async () => {
    const r = rig({ has: SPEECH });
    const view = await r.view('en');
    expect(view.runtime).toMatchObject({ kind: 'wasm', upgradeBytes: EN.bytes + FINDER.bytes + ADDON.bytes });
    expect((await r.install('en')).runtime?.kind).toBe('tiny');
  });
});

describe('a pick', () => {
  test('of the big model stays, whatever else is there: one press back, and forward again', async () => {
    const r = rig({ has: NATIVE_FILES, pick: 'fast' });
    expect((await r.view('en')).lighter).toBeUndefined();
    r.pick.current = undefined;
    await r.install('en');
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by tiny');
    r.pick.current = 'fast';
    expect((await r.view('en')).runtime?.kind).toBe('native');
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by native');
    r.pick.current = 'tiny';
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by tiny');
    expect((await r.view('en')).choice?.selected).toBe('tiny');
  });

  test('that is not here (any more) is served by TinyASR when that is all there is', async () => {
    const r = rig();
    await r.install('en');
    r.pick.current = 'fast';
    expect((await r.view('en')).runtime?.kind).toBe('tiny');
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by tiny');
  });

  test('every engine this machine can run is there to choose, with what it downloads', async () => {
    const r = rig({ google: true });
    const { choice } = await r.view('en');
    expect(choice?.selected).toBe('tiny');
    expect(choice?.options.map(option => [option.id, option.sizeBytes])).toEqual([
      ['tiny', sizeOf([EN, FINDER, ...VAD, ADDON])],
      ['fast', sizeOf(NATIVE_FILES)],
      ['google', GOOGLE_MODEL.bytes],
      ['google-small', GOOGLE_SMALL.bytes],
    ]);
    expect(choice?.options[0]?.description).toStartWith('Needs less power, makes more mistakes.');
    // Heard one of twenty with a microphone's hiss (2026-12-30): whoever picks it reads that before the call.
    expect(choice?.options[0]?.description).toEndWith('It often misses a short word such as "stop". Use the button.');
  });

  test('of TinyASR in a language it lacks is not shown as what runs', async () => {
    const r = rig({ has: NATIVE_FILES, pick: 'tiny', google: true });
    expect((await r.view('other')).choice).toMatchObject({
      selected: 'fast',
      options: [{ id: 'fast' }, { id: 'google' }, { id: 'google-small' }],
    });
    expect((await r.view('en')).choice?.selected).toBe('tiny');
  });

  test('with one engine there is nothing to choose; without a native build the slow one is the "fast listening"', async () => {
    const r = rig({ noNative: true });
    expect((await r.view('other')).choice).toBeUndefined();
    expect((await r.view('en')).choice?.options.map(option => option.sizeBytes)).toEqual([
      sizeOf([EN, FINDER, ...VAD]),
      sizeOf(SPEECH),
    ]);
  });
});

describe('while it is a choice and not the default', () => {
  test('nobody who did not choose gets it or reads of it; a pick brings it, and says what that downloads', async () => {
    const r = rig({ byDefault: false, has: NATIVE_FILES });
    const before = await r.view('en');
    expect([before.runtime?.kind, before.lighter, before.choice?.selected]).toEqual(['native', undefined, 'fast']);
    expect(before.choice?.options.map(option => option.id)).toEqual(['tiny', 'fast']);
    expect((await r.view('other')).lighter).toBeUndefined();
    r.pick.current = 'tiny';
    const picked = await r.view('en');
    expect(picked.runtime).toMatchObject({ kind: 'native', upgradeBytes: EN.bytes + FINDER.bytes });
    expect([picked.choice?.selected, picked.lighter]).toEqual(['tiny', undefined]);
    expect((await r.view('other')).lighter).toEqual({ noLanguage: true });
    expect((await r.install('en')).runtime?.kind).toBe('tiny');
    r.pick.current = undefined;
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by native');
  });

  test('a fresh machine is offered the engine it was offered before', async () => {
    const r = rig({ byDefault: false });
    expect((await r.view('en')).sizeBytes).toBe(sizeOf(NATIVE_FILES));
    expect((await r.install('en')).runtime?.kind).toBe('native');
  });
});

describe('two people, two languages', () => {
  test("the second one's model goes into the same thread, once, and each is heard in their own", async () => {
    const r = rig();
    await r.install('en');
    await r.install('de');
    await r.engine.transcribe(SOUND, 'en');
    const thread = r.threads.at(-1);
    await Promise.all([r.engine.transcribe(SOUND, 'de'), r.engine.transcribe(SOUND, 'fr')]);
    await r.engine.transcribe(SOUND, 'en');
    expect(r.threads.at(-1)).toBe(thread as Thread);
    expect(thread?.calls.filter(call => call.kind === 'pack')).toHaveLength(1);
    expect(
      thread?.calls.flatMap(call => (call.kind === 'transcribe' ? [call.language ?? 'none'] : [])).toSorted(),
    ).toEqual(['de', 'en', 'en', 'fr']);
  });

  test('a machine with one language only is not ready for another, and says what that one costs', async () => {
    const r = rig();
    await r.install('en');
    expect(await r.view('de')).toMatchObject({
      state: 'not_installed',
      sizeBytes: sizeOf([DE, FINDER, ...VAD, ADDON]),
      doneBytes: sizeOf([FINDER, ...VAD, ADDON]),
    });
    await expect(r.engine.transcribe(SOUND, 'de')).rejects.toMatchObject({ code: 'not_ready' });
  });

  test("a second model that will not load fails that person's words alone, and is tried again", async () => {
    const script: Script = {};
    const r = rig({ script });
    await r.install('en');
    await r.install('de');
    await r.engine.transcribe(SOUND, 'en');
    script.packFails = 'no memory for it';
    await expect(r.engine.transcribe(SOUND, 'de')).rejects.toThrow();
    script.packFails = undefined;
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by tiny');
    expect((await r.engine.transcribe(SOUND, 'de')).text).toBe('by tiny');
  });

  test('an open turn keeps its engine: a language TinyASR lacks waits its turn and is told so', async () => {
    const r = rig({ has: NATIVE_FILES });
    await r.install('en');
    const turn = await r.engine.openTurn('en');
    await expect(r.engine.transcribe(SOUND, 'other')).rejects.toThrow('Another voice chat is still being turned');
    turn.cancel();
    turn.cancel();
    expect((await r.engine.transcribe(SOUND, 'other')).text).toBe('by native');
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by tiny');
  });
});

describe('when it will not run', () => {
  test('on a fresh machine Install says so, offers the big model with its size and fetches nothing; the next press brings that one', async () => {
    const script: Script = { probeFails: 'GLIBC_2.99 not found' };
    const r = rig({ script });
    const failed = await r.install('en');
    expect(failed.state).toBe('failed');
    expect(failed.failure?.code).toBe('load_failed');
    expect(failed.failure?.sentence).toBe(
      'TinyASR could not start on Studio Mac. Install again to get the bigger model instead (0 MB).',
    );
    expect(failed.failure?.detail).toContain('GLIBC_2.99 not found');
    expect(r.requested).toEqual([]);
    // What the page's button would now download is the big model.
    expect(failed.sizeBytes).toBe(sizeOf(NATIVE_FILES));
    const next = await r.install('en');
    expect(next).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
    expect(next.runtime?.detail).toContain('GLIBC_2.99 not found');
    expect(next.lighter).toBeUndefined();
  });

  test('beside an engine that works it is said there, that engine goes on, and what was fetched for it goes', async () => {
    let fails = true;
    const r = rig({
      has: NATIVE_FILES,
      script: { loadFails: () => (fails ? new Error('the model is of another version') : undefined) },
    });
    const view = await r.install('en');
    expect(view).toMatchObject({ state: 'ready', runtime: { kind: 'native' } });
    expect(view.runtime?.detail).toContain('the model is of another version');
    expect([r.files.held.has(EN.role), r.files.held.has(FINDER.role)]).toEqual([false, false]);
    for (const file of NATIVE_FILES) expect(r.files.held.has(file.role)).toBe(true);
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by native');
    // A later press tries it again.
    fails = false;
    expect((await r.install('en')).runtime?.kind).toBe('tiny');
  });

  test('a program that stops is started again, and given up for the engine beside it when it stops three times in a row', async () => {
    let stops = false;
    const r = rig({
      has: NATIVE_FILES,
      script: { loadFails: () => (stops ? new ChildStopped('it crashed (SIGSEGV)') : undefined) },
    });
    await r.install('en');
    stops = true;
    await r.engine.unload();
    await expect(r.engine.transcribe(SOUND, 'en')).rejects.toThrow();
    await expect(r.engine.transcribe(SOUND, 'en')).rejects.toThrow();
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by native');
    const view = await r.view('en');
    expect(view.runtime?.kind).toBe('native');
    expect(view.runtime?.detail).toContain('it stopped 3 times in a row');
  });

  test('with nothing beside it the view is failed with the reason, never "not installed"', async () => {
    let fails = false;
    const r = rig({ script: { loadFails: () => (fails ? new Error('the model would not load') : undefined) } });
    await r.install('en');
    fails = true;
    await r.engine.unload();
    await expect(r.engine.transcribe(SOUND, 'en')).rejects.toThrow();
    const view = await r.view('en');
    expect(view).toMatchObject({ state: 'failed', failure: { code: 'load_failed' } });
    expect(view.failure?.detail).toContain('the model would not load');
  });

  test('a stop is said beside it while it still is the engine', async () => {
    const r = rig();
    await r.install('en');
    await r.engine.transcribe(SOUND, 'en');
    r.threads.at(-1)?.crash('it crashed (SIGSEGV)');
    const view = await r.view('en');
    expect(view.runtime).toMatchObject({ kind: 'tiny' });
    expect(view.runtime?.detail).toContain('TinyASR stopped: it crashed (SIGSEGV)');
    expect((await r.engine.transcribe(SOUND, 'en')).text).toBe('by tiny');
  });
});

describe('its files', () => {
  test('the library of another Ferretry is replaced before it is loaded, without a word', async () => {
    const r = rig();
    await r.install('en');
    r.files.held.set(LIBRARY.role, body('the build before'));
    r.files.puts.length = 0;
    await r.engine.unload();
    await r.engine.transcribe(SOUND, 'en');
    expect(r.files.puts).toEqual([LIBRARY.role]);
    expect(r.files.held.get(LIBRARY.role)).toEqual(body(LIBRARY.text));
  });

  test('a model that is not its pin is thrown away and never loaded', async () => {
    const r = rig();
    await r.install('en');
    await r.engine.unload();
    const loads = r.tinyLoads().length;
    r.files.held.set(EN.role, body('t'.repeat(EN.bytes)));
    await expect(r.engine.transcribe(SOUND, 'en')).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(r.files.held.has(EN.role)).toBe(false);
    expect(r.tinyLoads()).toHaveLength(loads);
  });

  test('Remove deletes all of it', async () => {
    const r = rig();
    await r.install('en');
    expect((await r.engine.remove('en')).state).toBe('not_installed');
    expect([...r.files.held.keys()]).toEqual([]);
  });

  test('a Cancel takes back what it fetched and leaves the engine that was there', async () => {
    const r = rig({ has: NATIVE_FILES });
    await r.engine.install('en');
    const view = VoiceEngineViewSchema.parse(await r.engine.cancelInstall('en'));
    expect(view.runtime?.kind).toBe('native');
    expect([r.files.held.has(EN.role), r.files.held.has(FINDER.role)]).toEqual([false, false]);
  });
});
