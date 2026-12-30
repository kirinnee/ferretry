import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { ENGINE_HOSTS } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import type { EnginePathsPort } from '../../../daemon/lib/engine/ports.ts';
import { AFTER_CALL_UNLOAD } from '../../../daemon/lib/engine/stay.ts';
import { NATIVE_ADDON_ROLE, type NativeParts, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { SPEAKER_MODEL, SPEAKER_NOTICE, SPEAKER_SENTENCES } from '../../../daemon/lib/speaker/catalog.ts';
import { SpeakerEmbedding } from '../../../daemon/lib/speaker/embedder.ts';
import type { SpeakerCall, SpeakerThread } from '../../../daemon/lib/speaker/protocol.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * The machine's speaker embedder against a fake thread: the DECISIONS (when it says not ok and why, when the model is fetched,
 * when the thread is loaded, ended and given up on), never TitaNet itself (`tests/realworld/speaker-embedding.realworld.test.ts`).
 */

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const pin = (role: string, text: string): EngineFile => ({
  role,
  label: role,
  url: `https://cdn.jsdelivr.net/x/${role}`,
  bytes: bytesOf(text).byteLength,
  sha256: createHash('sha256').update(bytesOf(text)).digest('hex'),
});

const TARGET: NativeTarget = {
  key: 'test-x64',
  files: [
    pin(NATIVE_ADDON_ROLE, 'addon'),
    pin('libsherpa-onnx-c-api.so', 'c api'),
    pin('libonnxruntime.so', 'runtime'),
  ],
};
const MODEL_TEXT = 'the voiceprint model';
const MODEL: EngineFile = { ...pin('titanet-small', MODEL_TEXT), url: 'https://huggingface.co/x/titanet' };
const NATIVE: NativeParts = { target: TARGET, threads: () => 4, platform: 'test-x64' };

class Files implements EnginePathsPort {
  /** Every size read rejects while set (the state port failing). */
  sizeError: Error | undefined;
  readonly held = new Map<string, Uint8Array>();
  constructor(private readonly dir: string) {}
  pathOf(file: { role: string }) {
    return `/state/voice/models/${this.dir}/${file.role}`;
  }
  async freeBytes() {
    return undefined;
  }
  async size(file: { role: string }) {
    if (this.sizeError !== undefined) throw this.sizeError;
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
}

/** A clock that runs a timer only when the test says so. */
class Timers {
  readonly pending: { readonly ms: number; readonly run: () => void; live: boolean }[] = [];
  after = (duration: unknown, run: () => void): (() => void) => {
    const timer = { ms: Number(duration), run, live: true };
    this.pending.push(timer);
    return () => {
      timer.live = false;
    };
  };
  /** Fires every live timer once. */
  fire(): void {
    for (const timer of this.pending.splice(0)) if (timer.live) timer.run();
  }
}

interface Script {
  loadFails?: boolean;
  /** The release call rejects (the worker is gone). */
  releaseFails?: boolean;
  /** Each embed call rejects with this while set. */
  embedError?: Error;
  loadGate?: Promise<void>;
}

class ThreadFake implements SpeakerThread {
  readonly requests: SpeakerCall[] = [];
  terminated = false;
  /** Why its engine let it go: what the log will say. */
  why: string | undefined;
  private listeners: ((stopped?: string) => void)[] = [];
  constructor(private readonly script: Script) {}
  async call(request: SpeakerCall) {
    this.requests.push(request);
    if (this.terminated) throw new ChildStopped('stopped');
    switch (request.kind) {
      case 'load':
        await this.script.loadGate;
        if (this.script.loadFails) throw new Error('libstdc++.so.6: cannot open shared object file');
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 12, dim: 192 };
      case 'release':
        if (this.script.releaseFails) throw new Error('the worker is gone');
        return { id: 1, ok: true as const, kind: 'release' as const };
      case 'embed':
        if (this.script.embedError !== undefined) throw this.script.embedError;
        return {
          id: 1,
          ok: true as const,
          kind: 'embed' as const,
          embedding: new Float32Array([0.6, 0.8]),
          embedMs: 1,
        };
    }
  }
  async terminate(why?: string) {
    this.why = why;
    this.terminated = true;
  }
  onEnd(listener: (stopped?: string) => void) {
    this.listeners.push(listener);
  }
  /** The host ended on its own. */
  end(stopped?: string) {
    this.terminated = true;
    for (const listener of this.listeners) listener(stopped);
  }
}

function rig(
  options: {
    native?: NativeParts | undefined;
    engine?: boolean;
    model?: boolean;
    script?: Script;
    room?: () => Promise<() => void>;
  } = {},
) {
  const engineFiles = new Files('parakeet');
  const files = new Files('speaker');
  if (options.engine !== false) for (const file of TARGET.files) engineFiles.held.set(file.role, bytesOf(textOf(file)));
  if (options.model === true) files.held.set(MODEL.role, bytesOf(MODEL_TEXT));
  const threads: ThreadFake[] = [];
  const timers = new Timers();
  const requested: string[] = [];
  let served: Uint8Array | undefined = bytesOf(MODEL_TEXT);
  const logged: string[] = [];
  const speaker = new SpeakerEmbedding({
    http: {
      request: async url => {
        requested.push(url);
        return served === undefined ? new Response('no', { status: 404 }) : new Response(served as BodyInit);
      },
    },
    clock: { after: timers.after as never },
    engineFiles,
    files,
    native: 'native' in options ? options.native : NATIVE,
    model: MODEL,
    ...(options.room === undefined ? {} : { room: options.room }),
    start: () => {
      const thread = new ThreadFake(options.script ?? {});
      threads.push(thread);
      return thread;
    },
    log: { info: message => logged.push(message), warn: message => logged.push(message) },
  });
  return {
    speaker,
    engineFiles,
    files,
    threads,
    timers,
    requested,
    logged,
    serve: (bytes: Uint8Array | undefined) => {
      served = bytes;
    },
  };
}

const TEXTS: Record<string, string> = {
  [NATIVE_ADDON_ROLE]: 'addon',
  'libsherpa-onnx-c-api.so': 'c api',
  'libonnxruntime.so': 'runtime',
};
const textOf = (file: EngineFile): string => TEXTS[file.role] ?? '';

const SECOND = new Float32Array(16_000);
const DOWNLOADING = { ok: false, sentence: SPEAKER_SENTENCES.downloading, why: 'downloading' } as const;

describe('the room it needs', () => {
  test('is asked right before the load and given back when that is over; without room nothing starts, and the next call asks again', async () => {
    let free = false;
    const said: string[] = [];
    const r = rig({
      model: true,
      room: async () => {
        said.push('asked');
        if (!free) throw new Error('Voice needs about 0.3 GB');
        return () => void said.push(`over, ${r.threads.length} started`);
      },
    });
    expect(await r.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.room });
    expect(r.threads).toHaveLength(0);
    free = true;
    expect(await r.speaker.available()).toEqual({ ok: true });
    // Loaded: nobody asks a second time.
    await r.speaker.embed(SECOND);
    expect(said).toEqual(['asked', 'asked', 'over, 1 started']);
  });

  test('is given back when the load fails, and when the engine was let go of while it was asked', async () => {
    let over = 0;
    const failing = rig({
      model: true,
      script: { loadFails: true },
      room: async () => () => {
        over += 1;
      },
    });
    expect((await failing.speaker.available()).ok).toBe(false);
    expect(over).toBe(1);
    const asking = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const late = rig({
      model: true,
      room: async () => {
        asked.resolve();
        await asking.promise;
        return () => {
          over += 1;
        };
      },
    });
    const waiting = late.speaker.available();
    await asked.promise;
    const gone = late.speaker.unload('idle');
    asking.resolve();
    await gone;
    expect((await waiting).ok).toBe(false);
    expect([over, late.threads.length]).toEqual([2, 0]);
  });
});

// The catalog's model is the pinned one; the tests' tiny model stands in for it everywhere the embedder reads it by value.
// (The embedder reads `SPEAKER_MODEL`: the rig's files hold bytes that match THAT pin through the real catalog below.)
describe('the speaker model and its notice', () => {
  test('is pinned by size and SHA-256, from a commit-pinned address on a host Install already declares', () => {
    expect(SPEAKER_MODEL.bytes).toBe(40_257_283);
    expect(SPEAKER_MODEL.sha256).toBe('ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e');
    const url = new URL(SPEAKER_MODEL.url);
    expect(ENGINE_HOSTS as readonly string[]).toContain(url.hostname);
    expect(url.pathname).toMatch(/\/resolve\/[0-9a-f]{40}\/nemo_en_titanet_small\.onnx$/u);
  });

  test('the notice names the creator, both licences, the weights and the model page', () => {
    for (const part of [
      'NVIDIA',
      'Apache-2.0',
      'CC-BY-4.0',
      'https://creativecommons.org/licenses/by/4.0/',
      'https://huggingface.co/csukuangfj/speaker-embedding-models',
      'https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models',
      'https://catalog.ngc.nvidia.com/orgs/nvidia/teams/nemo/models/titanet_small',
    ])
      expect(SPEAKER_NOTICE).toContain(part);
  });
});

describe('when speaker recognition cannot run', () => {
  test('no native build for this platform: not ok, and nothing is fetched or started', async () => {
    const test = rig({ native: { target: undefined, threads: () => 1, platform: 'test-x64' } });
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.platform });
    expect(test.threads).toHaveLength(0);
    expect(test.requested).toHaveLength(0);
  });

  test('no native parts at all: not ok', async () => {
    const test = rig({ native: undefined });
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.platform });
  });

  test('the native library is not installed: not ok, and the model is not fetched for a machine that cannot use it', async () => {
    const test = rig({ engine: false });
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.native });
    test.speaker.prefetch();
    await test.speaker.settled();
    expect(test.requested).toHaveLength(0);
  });

  test('embed refuses with the same sentence, and a bad length is refused before anything starts', async () => {
    const test = rig({ engine: false });
    await expect(test.speaker.embed(SECOND)).rejects.toThrow(SPEAKER_SENTENCES.native);
    await expect(test.speaker.embed(new Float32Array(10))).rejects.toBeInstanceOf(RangeError);
    await expect(test.speaker.embed(new Float32Array(16_000 * 31))).rejects.toBeInstanceOf(RangeError);
    expect(test.threads).toHaveLength(0);
  });
});

describe('the model file', () => {
  test('a machine that installed speech earlier gets the model by itself, in the background, and uses it from then on', async () => {
    const test = rig();
    // First use: the model is not there. Not ok (say so), the fetch starts, and nothing is started or waited on.
    expect(await test.speaker.available()).toEqual(DOWNLOADING);
    expect(test.threads).toHaveLength(0);
    await test.speaker.settled();
    expect(test.requested).toEqual([MODEL.url]);
    expect(test.files.held.has(MODEL.role)).toBe(true);
    expect(await test.speaker.available()).toEqual({ ok: true });
    // Fetched once, whole: later uses read it from disk.
    expect(test.requested).toHaveLength(1);
  });

  test('the speech Install can start the fetch (prefetch), and one fetch serves every asker', async () => {
    const test = rig();
    test.speaker.prefetch();
    test.speaker.prefetch();
    await test.speaker.settled();
    expect(test.requested).toHaveLength(1);
    expect(test.files.held.has(MODEL.role)).toBe(true);
  });

  test('a download that is not the pin is thrown away, said, and not retried until the hold ends', async () => {
    const test = rig();
    test.serve(bytesOf('forged'));
    expect(await test.speaker.available()).toEqual(DOWNLOADING);
    await test.speaker.settled();
    expect(test.files.held.has(MODEL.role)).toBe(false);
    expect(await test.speaker.available()).toEqual({
      ok: false,
      sentence: SPEAKER_SENTENCES.model,
      why: 'not_downloaded',
    });
    expect(test.requested).toHaveLength(1);
    // The hold ends (the clock), the server is right again: the next use fetches and then works.
    // The verdict "could not download" ends with the hold: the retry is "downloading" again, not the old failure.
    test.timers.fire();
    test.serve(bytesOf(MODEL_TEXT));
    expect(await test.speaker.available()).toEqual(DOWNLOADING);
    await test.speaker.settled();
    expect(test.requested).toHaveLength(2);
    expect(await test.speaker.available()).toEqual({ ok: true });
  });

  test('a saved model that is not the pin is deleted and never loaded', async () => {
    const test = rig({ model: true });
    test.files.held.set(MODEL.role, bytesOf('X'.repeat(MODEL.bytes)));
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.refused });
    expect(test.files.held.has(MODEL.role)).toBe(false);
    expect(test.threads).toHaveLength(0);
  });

  test('a native library that is not the pin is not loaded, and is not deleted from here (the speech engine owns it)', async () => {
    const test = rig({ model: true });
    test.engineFiles.held.set('libonnxruntime.so', bytesOf('rutime'));
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.native });
    expect(test.engineFiles.held.has('libonnxruntime.so')).toBe(true);
    expect(test.threads).toHaveLength(0);
  });
});

describe('the thread', () => {
  test('loads once, by path and pin, with one thread, and embeds on it', async () => {
    const test = rig({ model: true });
    expect(await test.speaker.available()).toEqual({ ok: true });
    const embedding = await test.speaker.embed(SECOND);
    expect([...embedding]).toEqual([...new Float32Array([0.6, 0.8])]);
    expect(test.threads).toHaveLength(1);
    const [load, embed] = test.threads[0]?.requests ?? [];
    expect(load).toEqual({
      kind: 'load',
      addon: '/state/voice/models/parakeet/sherpa-onnx.node',
      threads: 1,
      model: { path: '/state/voice/models/speaker/titanet-small', bytes: MODEL.bytes, sha256: MODEL.sha256 },
    });
    expect(embed).toMatchObject({ kind: 'embed', samples: SECOND });
  });

  test('concurrent first uses share one load', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const test = rig({ model: true, script: { loadGate: gate } });
    const both = Promise.all([test.speaker.available(), test.speaker.embed(SECOND)]);
    await Bun.sleep(5);
    open();
    expect((await both)[0]).toEqual({ ok: true });
    expect(test.threads).toHaveLength(1);
  });

  test('is ended after the idle time, its native handles released first, and loads again at the next use', async () => {
    const test = rig({ model: true });
    await test.speaker.embed(SECOND);
    const first = test.threads[0] as ThreadFake;
    test.timers.fire();
    await Bun.sleep(5);
    expect(first.requests.map(request => request.kind)).toEqual(['load', 'embed', 'release']);
    expect(first).toMatchObject({ terminated: true, why: 'idle' });
    await test.speaker.embed(SECOND);
    expect(test.threads).toHaveLength(2);
  });

  test('told that the last call has ended, it leaves in one minute; one that is not loaded starts no timer', async () => {
    const test = rig({ model: true });
    const armed = () => test.timers.pending.filter(timer => timer.live).map(timer => timer.ms);
    test.speaker.rest(AFTER_CALL_UNLOAD);
    expect(armed()).toEqual([]);
    await test.speaker.embed(SECOND);
    test.speaker.rest(AFTER_CALL_UNLOAD);
    expect(armed()).toEqual([Number(AFTER_CALL_UNLOAD)]);
    test.timers.fire();
    await Bun.sleep(5);
    expect(test.threads[0]).toMatchObject({ terminated: true, why: 'idle' });
  });

  test('the lock makes room for hearing when it is loaded, and loads again at its next use', async () => {
    const test = rig({ model: true });
    expect(await test.speaker.giveWay()).toBe(false);
    await test.speaker.embed(SECOND);
    expect(await test.speaker.giveWay()).toBe(true);
    expect(test.threads[0]).toMatchObject({ terminated: true, why: 'pick' });
    await test.speaker.embed(SECOND);
    expect(test.threads).toHaveLength(2);
  });

  test('a thread that will not release its handles is still ended', async () => {
    const test = rig({ model: true, script: { releaseFails: true } });
    await test.speaker.embed(SECOND);
    await test.speaker.unload();
    expect(test.threads[0]?.terminated).toBe(true);
  });

  test('a load that fails says one sentence, ends its thread, and is not tried again until a restart', async () => {
    const test = rig({ model: true, script: { loadFails: true } });
    const said = await test.speaker.available();
    expect(said).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.load });
    expect(test.threads[0]?.terminated).toBe(true);
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.load });
    expect(test.threads).toHaveLength(1);
  });

  test('a host that stops is started again at the next use, and is given up after three stops in a row', async () => {
    const test = rig({ model: true });
    for (let stops = 1; stops <= 3; stops += 1) {
      expect(await test.speaker.available()).toEqual({ ok: true });
      test.threads.at(-1)?.end('it crashed (SIGSEGV)');
    }
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.load });
    expect(test.threads).toHaveLength(3);
  });

  test('an embed that fails answers a fixed sentence: no audio, no engine text', async () => {
    const test = rig({ model: true, script: { embedError: new Error('secret words were here') } });
    const error = await test.speaker.embed(SECOND).then(
      () => undefined,
      (caught: unknown) => caught as Error,
    );
    expect(error?.message).toBe('A voiceprint could not be made from that speech.');
    expect(String(error?.stack)).not.toContain('secret');
  });

  test('stopping while it loads ends that thread and publishes nothing', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (open = resolve));
    const test = rig({ model: true, script: { loadGate: gate } });
    const pending = test.speaker.available();
    await Bun.sleep(5);
    await test.speaker.unload();
    open();
    expect((await pending).ok).toBe(false);
    expect(test.threads[0]?.terminated).toBe(true);
  });
});

describe('failures that must not escape', () => {
  test('a state port that fails inside the load is "unavailable" for available() and embed(), never a raw rejection, and recovers', async () => {
    const test = rig({ model: true });
    test.files.sizeError = new Error('EIO: disk gone');
    expect(await test.speaker.available()).toEqual({ ok: false, sentence: SPEAKER_SENTENCES.load });
    const error = await test.speaker.embed(SECOND).then(
      () => undefined,
      (caught: unknown) => caught as Error,
    );
    expect(error?.name).toBe('SpeakerUnavailable');
    expect(error?.message).toBe(SPEAKER_SENTENCES.load);
    expect(String(error?.message)).not.toContain('EIO');
    expect(test.logged).toContain('voice.speaker.load_error');
    expect(test.threads).toHaveLength(0);
    // Nothing is remembered: the disk answers again and the next use loads.
    test.files.sizeError = undefined;
    expect(await test.speaker.available()).toEqual({ ok: true });
  });

  test('a hash read that fails is "unavailable" too', async () => {
    const test = rig({ model: true });
    test.files.verify = async () => {
      throw new Error('EIO: read failed');
    };
    const error = await test.speaker.embed(SECOND).then(
      () => undefined,
      (caught: unknown) => caught as Error,
    );
    expect(error?.name).toBe('SpeakerUnavailable');
    expect(test.threads).toHaveLength(0);
  });

  test('a state port that fails while the model fetch starts is a fetch that failed, never a rejection', async () => {
    const test = rig();
    test.engineFiles.sizeError = new Error('EIO: disk gone');
    test.speaker.prefetch();
    await test.speaker.settled();
    expect(test.logged).toContain('voice.speaker.fetch_failed');
    expect(test.requested).toHaveLength(0);
    // Held for the retry time, then tried again once the port answers.
    test.speaker.prefetch();
    await test.speaker.settled();
    expect(test.logged.filter(message => message === 'voice.speaker.fetch_failed')).toHaveLength(1);
    test.engineFiles.sizeError = undefined;
    test.timers.fire();
    test.speaker.prefetch();
    await test.speaker.settled();
    expect(test.requested).toEqual([MODEL.url]);
    expect(test.files.held.has(MODEL.role)).toBe(true);
  });
});

describe('removing the model with the speech engine', () => {
  test('ends the thread and deletes the model, and says it has none on disk', async () => {
    const test = rig({ model: true });
    await test.speaker.embed(SECOND);
    expect(await test.speaker.bytesOnDisk()).toBe(MODEL.bytes);
    await test.speaker.remove();
    expect(test.files.held.has(MODEL.role)).toBe(false);
    expect(test.threads[0]?.terminated).toBe(true);
    expect(await test.speaker.bytesOnDisk()).toBe(0);
    // Removing again, with nothing there, is not an error.
    await test.speaker.remove();
  });

  test('a size read that fails says it has none on disk, never a rejection', async () => {
    const test = rig({ model: true });
    expect(await test.speaker.bytesOnDisk()).toBe(MODEL.bytes);
    test.files.sizeError = new Error('EIO: disk gone');
    expect(await test.speaker.bytesOnDisk()).toBe(0);
  });

  test('a download in flight is ended, the model does not land after the removal, and it holds nothing', async () => {
    const test = rig();
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const slow = new SpeakerEmbedding({
      http: {
        request: async (_url, init) => {
          await gate;
          if (init?.signal?.aborted === true) throw new DOMException('aborted', 'AbortError');
          return new Response(bytesOf(MODEL_TEXT) as BodyInit);
        },
      },
      clock: { after: test.timers.after as never },
      engineFiles: test.engineFiles,
      files: test.files,
      native: NATIVE,
      model: MODEL,
      start: () => new ThreadFake({}),
      log: { info: () => undefined, warn: message => test.logged.push(message) },
    });
    slow.prefetch();
    await Bun.sleep(5);
    const removing = slow.remove();
    release();
    await removing;
    expect(test.files.held.has(MODEL.role)).toBe(false);
    expect(test.logged).not.toContain('voice.speaker.fetch_failed');
  });

  test("the notice it hands the engine is the catalog's own", () => {
    expect(rig().speaker.notice).toBe(SPEAKER_NOTICE);
  });
});
