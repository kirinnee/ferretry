import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { KeywordEngine } from '../../../daemon/lib/engine/keyword-engine.ts';
import type { EnginePathsPort, KeywordThread } from '../../../daemon/lib/engine/ports.ts';
import type { KeywordCall } from '../../../daemon/lib/engine/protocol.ts';
import { NATIVE_ADDON_ROLE, type NativeParts, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * The machine's keyword engine against a fake thread: the DECISIONS (when it hands a stream a port and when it says "none", when
 * the model is fetched, when the thread is loaded, ended and given up on), never the spotter itself (the AEC rig's keyword cells).
 */

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const pin = (role: string, text: string): EngineFile => ({
  role,
  label: role,
  url: `https://www.modelscope.cn/x/${role}`,
  bytes: bytesOf(text).byteLength,
  sha256: createHash('sha256').update(bytesOf(text)).digest('hex'),
});

const TARGET: NativeTarget = {
  key: 'test-x64',
  files: [pin(NATIVE_ADDON_ROLE, 'addon'), pin('libsherpa-onnx-c-api.so', 'c api')],
};
const NATIVE: NativeParts = { target: TARGET, threads: () => 4, platform: 'test-x64' };
const MODEL_TEXTS: Record<string, string> = {
  'kws-encoder': 'encoder',
  'kws-decoder': 'decoder',
  'kws-joiner': 'joiner',
  'kws-tokens': 'tokens',
  'kws-keywords': 'keywords',
};
const MODEL: readonly EngineFile[] = Object.entries(MODEL_TEXTS).map(([role, text]) => pin(role, text));
const NATIVE_TEXTS: Record<string, string> = { [NATIVE_ADDON_ROLE]: 'addon', 'libsherpa-onnx-c-api.so': 'c api' };

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>();
  constructor(private readonly dir: string) {}
  pathOf(file: { role: string }) {
    return `/state/voice/models/${this.dir}/${file.role}`;
  }
  async freeBytes() {
    return undefined;
  }
  async size(file: { role: string }) {
    return this.held.get(file.role)?.byteLength;
  }
  async write(file: { role: string }, bytes: Uint8Array) {
    this.held.set(file.role, bytes);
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

class Timers {
  readonly pending: { readonly run: () => void; live: boolean }[] = [];
  after = (_duration: unknown, run: () => void): (() => void) => {
    const timer = { run, live: true };
    this.pending.push(timer);
    return () => {
      timer.live = false;
    };
  };
  fire(): void {
    for (const timer of this.pending.splice(0)) if (timer.live) timer.run();
  }
}

interface Script {
  loadFails?: boolean;
  /** The load answers only when this resolves. */
  loadGate?: Promise<void>;
  /** The release and reset calls reject (the worker is gone). */
  callsFail?: boolean;
  /** The next feed answers this hit. */
  hit?: { keyword: string; agoS: number };
  feedError?: Error;
  /** The next feeds (in the order they are sent) each answer, or are refused, only when their `settle` resolves. */
  feedPlan?: { settle: Promise<void>; fail: boolean }[];
}

class ThreadFake implements KeywordThread {
  readonly requests: KeywordCall[] = [];
  terminated = false;
  private listeners: ((stopped?: string) => void)[] = [];
  constructor(private readonly script: Script) {}
  async call(request: KeywordCall) {
    this.requests.push(request);
    if (this.terminated) throw new ChildStopped('stopped');
    switch (request.kind) {
      case 'kws-load':
        await this.script.loadGate;
        if (this.script.loadFails) throw new Error('libstdc++.so.6: cannot open shared object file');
        return { id: 1, ok: true as const, kind: 'kws-load' as const, loadMs: 9 };
      case 'kws-feed': {
        const plan = this.script.feedPlan?.shift();
        if (plan !== undefined) {
          await plan.settle;
          if (plan.fail) throw new Error('native abort');
        }
        if (this.script.feedError !== undefined) throw this.script.feedError;
        const hit = this.script.hit;
        this.script.hit = undefined;
        return { id: 1, ok: true as const, kind: 'kws-feed' as const, ...(hit === undefined ? {} : { hit }) };
      }
      case 'kws-reset':
        if (this.script.callsFail) throw new Error('the worker is gone');
        return { id: 1, ok: true as const, kind: 'kws-reset' as const };
      case 'release':
        if (this.script.callsFail) throw new Error('the worker is gone');
        return { id: 1, ok: true as const, kind: 'release' as const };
    }
  }
  async terminate() {
    this.terminated = true;
  }
  onEnd(listener: (stopped?: string) => void) {
    this.listeners.push(listener);
  }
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
    enabled?: boolean;
    /** The bytes a download answers for a role (default: the pinned ones). */
    served?: (role: string) => string;
  } = {},
) {
  const engineFiles = new Files('parakeet');
  const files = new Files('kws');
  if (options.engine !== false)
    for (const file of TARGET.files) engineFiles.held.set(file.role, bytesOf(NATIVE_TEXTS[file.role] ?? ''));
  if (options.model === true)
    for (const file of MODEL) files.held.set(file.role, bytesOf(MODEL_TEXTS[file.role] ?? ''));
  const threads: ThreadFake[] = [];
  const timers = new Timers();
  const requested: string[] = [];
  const logged: string[] = [];
  const statuses: { state: unknown; reason: unknown }[] = [];
  const script = options.script ?? {};
  const engine = new KeywordEngine({
    http: {
      request: async url => {
        requested.push(url);
        const role = url.split('/').at(-1) ?? '';
        return new Response(bytesOf(options.served?.(role) ?? MODEL_TEXTS[role] ?? '') as BodyInit);
      },
    },
    clock: { after: timers.after as never },
    engineFiles,
    files,
    native: 'native' in options ? options.native : NATIVE,
    model: MODEL,
    keywords: '▁ST O P @STOP\n',
    enabled: () => options.enabled !== false,
    start: () => {
      const thread = new ThreadFake(script);
      threads.push(thread);
      return thread;
    },
    log: {
      info: (message, fields) => {
        logged.push(message);
        if (message === 'voice.keywords.status') statuses.push({ state: fields?.state, reason: fields?.reason });
      },
      warn: message => logged.push(message),
    },
  });
  return { engine, engineFiles, files, threads, timers, requested, logged, statuses, script };
}

const SECOND = new Float32Array(16_000);

describe('the one status line of a daemon start', () => {
  const said = (test: ReturnType<typeof rig>): { state: unknown; reason: unknown }[] => test.statuses;
  test('on: the library and the model are here', async () => {
    const test = rig({ model: true });
    await test.engine.report();
    expect(said(test)).toEqual([{ state: 'on', reason: 'ready' }]);
  });
  test('off by the setting, whatever else is here', async () => {
    const test = rig({ model: true, enabled: false });
    await test.engine.report();
    expect(said(test)).toEqual([{ state: 'off', reason: 'switched off by the keywordSpotter setting' }]);
  });
  test('missing: the model files are not on this machine yet (and nothing is fetched by saying so)', async () => {
    const test = rig();
    await test.engine.report();
    expect(said(test)).toEqual([{ state: 'missing', reason: 'the model files are not on this machine yet' }]);
    expect(test.requested).toHaveLength(0);
  });
  test('unavailable: no native build, or the native engine not installed', async () => {
    const none = rig({ native: undefined });
    await none.engine.report();
    expect(said(none)).toEqual([{ state: 'unavailable', reason: 'this machine has no native speech engine' }]);
    const bare = rig({ engine: false });
    await bare.engine.report();
    expect(said(bare)).toEqual([{ state: 'unavailable', reason: 'the native speech engine is not installed' }]);
  });
  test('said once however often it is asked, and a failing disk is a line too, never a throw', async () => {
    const test = rig({ model: true });
    await test.engine.report();
    await test.engine.report();
    expect(said(test)).toHaveLength(1);
    const broken = rig({ model: true });
    (broken.files as { size: Files['size'] }).size = async () => {
      throw new Error('disk gone');
    };
    await expect(broken.engine.report()).resolves.toBeUndefined();
    expect(said(broken)[0]?.state).toBe('unknown');
  });
  test('a failing disk says its error CODE only, never the message (which may hold a path), and none without a code', async () => {
    const withCode = rig({ model: true });
    (withCode.files as { size: Files['size'] }).size = async () => {
      throw Object.assign(new Error("EACCES: permission denied, stat '/home/someone/secret/path'"), { code: 'EACCES' });
    };
    await withCode.engine.report();
    expect(said(withCode)).toEqual([{ state: 'unknown', reason: 'EACCES' }]);
    const plain = rig({ model: true });
    (plain.files as { size: Files['size'] }).size = async () => {
      throw new Error('cannot read /home/someone/secret/path');
    };
    await plain.engine.report();
    expect(said(plain)).toEqual([{ state: 'unknown', reason: 'unreadable' }]);
    const odd = rig({ model: true });
    (odd.files as { size: Files['size'] }).size = async () => {
      throw Object.assign(new Error('x'), { code: '/home/someone/secret/path' });
    };
    await odd.engine.report();
    expect(said(odd)).toEqual([{ state: 'unknown', reason: 'unreadable' }]);
    expect(JSON.stringify([said(withCode), said(plain), said(odd)])).not.toContain('/home');
  });
});

describe('when this machine has no spotter', () => {
  test('no native build: no port, nothing fetched or started', async () => {
    const test = rig({ native: { target: undefined, threads: () => 1, platform: 'test-x64' } });
    expect(await test.engine.open()).toBeUndefined();
    expect(test.threads).toHaveLength(0);
    expect(test.requested).toHaveLength(0);
  });

  test('the native library is not installed: no port, and the model is not fetched for a machine that cannot use it', async () => {
    const test = rig({ engine: false });
    expect(await test.engine.open()).toBeUndefined();
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.requested).toHaveLength(0);
    expect(test.threads).toHaveLength(0);
  });

  test('the setting is off: an Install-time prefetch downloads nothing', async () => {
    const test = rig({ enabled: false });
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.requested).toHaveLength(0);
    expect(test.logged).not.toContain('voice.keywords.fetch');
    expect(test.files.held.size).toBe(0);
  });

  test('the setting is off: open answers nothing at once, even with the library and the model on disk, and starts and fetches nothing', async () => {
    const test = rig({ model: true, enabled: false });
    expect(await test.engine.open()).toBeUndefined();
    expect(test.threads).toHaveLength(0);
    expect(test.requested).toHaveLength(0);
  });

  test('a download refused for not being the pinned bytes leaves no file, no port and no error, and open does not wait for it', async () => {
    const test = rig({ served: () => 'not the pinned bytes' });
    expect(await test.engine.open()).toBeUndefined();
    await test.engine.settled();
    expect(test.files.held.size).toBe(0);
    expect(test.logged).toContain('voice.keywords.fetch_failed');
    expect(test.threads).toHaveLength(0);
    // The next stream is not held up either, and nothing is requested again until the hold has passed.
    const before = test.requested.length;
    expect(await test.engine.open()).toBeUndefined();
    await test.engine.settled();
    expect(test.requested).toHaveLength(before);
  });

  test('the model is not there and nothing can fetch it: open answers nothing at once and never throws', async () => {
    const test = rig();
    (test.engine as unknown as { parts: { http: { request: () => Promise<Response> } } }).parts.http.request = () =>
      Promise.reject(new Error('offline'));
    await expect(test.engine.open()).resolves.toBeUndefined();
    await test.engine.settled();
    expect(test.threads).toHaveLength(0);
  });

  test('the same prefetch with the setting on fetches the model', async () => {
    const test = rig();
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.requested.map(url => url.split('/').at(-1))).toEqual(MODEL.map(file => file.role));
  });

  test('the model is not on disk: no port now, and it is fetched in the background for the next stream', async () => {
    const test = rig();
    expect(await test.engine.open()).toBeUndefined();
    await test.engine.settled();
    expect(test.requested.map(url => url.split('/').at(-1))).toEqual(MODEL.map(file => file.role));
    expect(await test.engine.open()).toBeDefined();
  });

  test('a download that fails leaves the machine without a spotter, tries again only after the hold, and throws at nobody', async () => {
    const test = rig();
    (test.files as { put: Files['put'] }).put = async () => {
      throw new Error('no network');
    };
    expect(await test.engine.open()).toBeUndefined();
    await test.engine.settled();
    const asked = test.requested.length;
    expect(test.logged).toContain('voice.keywords.fetch_failed');
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.requested).toHaveLength(asked);
    test.timers.fire();
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.requested.length).toBeGreaterThan(asked);
  });
});

describe('with the library and the model', () => {
  test('a port feeds the thread the stream’s audio and answers its hit', async () => {
    const test = rig({ model: true });
    const port = await test.engine.open();
    expect(test.threads).toHaveLength(1);
    expect(test.threads[0]?.requests[0]).toMatchObject({
      kind: 'kws-load',
      keywords: '▁ST O P @STOP\n',
      paths: { encoder: '/state/voice/models/kws/kws-encoder', keywords: '/state/voice/models/kws/kws-keywords' },
    });
    expect(await port?.feed(SECOND)).toBeUndefined();
    test.script.hit = { keyword: 'STOP', agoS: 0.3 };
    expect(await port?.feed(SECOND)).toEqual({ keyword: 'STOP', agoS: 0.3 });
  });

  test('two streams are two keys on one thread', async () => {
    const test = rig({ model: true });
    const first = await test.engine.open();
    const second = await test.engine.open();
    await first?.feed(SECOND);
    await second?.feed(SECOND);
    expect(test.threads).toHaveLength(1);
    const keys = test.threads[0]?.requests.flatMap(request => (request.kind === 'kws-feed' ? [request.key] : []));
    expect(new Set(keys).size).toBe(2);
  });

  test('a reset and a close let go of the stream’s handle on the thread', async () => {
    const test = rig({ model: true });
    const port = await test.engine.open();
    await port?.reset();
    port?.close();
    expect(test.threads[0]?.requests.filter(request => request.kind === 'kws-reset')).toHaveLength(2);
    // a closed port hears nothing more
    expect(await port?.feed(SECOND)).toBeUndefined();
  });

  test('a feed that fails hears nothing and never throws', async () => {
    const test = rig({ model: true, script: { feedError: new ChildStopped('the host stopped') } });
    const port = await test.engine.open();
    expect(await port?.feed(SECOND)).toBeUndefined();
  });

  test('a feed the thread keeps refusing says why each time and, after three in a row, is never sent again', async () => {
    const test = rig({ model: true, script: { feedError: new Error('native abort') } });
    const port = await test.engine.open();
    for (let at = 0; at < 6; at += 1) expect(await port?.feed(SECOND)).toBeUndefined();
    expect(test.logged.filter(message => message === 'voice.keywords.feed_failed')).toHaveLength(3);
    expect(test.logged).toContain('voice.keywords.feed_given_up');
    expect(test.threads[0]?.requests.filter(request => request.kind === 'kws-feed')).toHaveLength(3);
  });

  test('once a port has given up, a feed that was already queued and then succeeds neither resets it nor admits more work', async () => {
    const gates = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
    const [first, second, third, last] = gates;
    const script: Script = {
      feedPlan: gates.map((gate, at) => ({ settle: gate.promise, fail: at < 3 })),
    };
    const test = rig({ model: true, script });
    const port = await test.engine.open();
    // Four feeds are on the thread before any has settled: three will be refused, the fourth answers last.
    const feeds = [1, 2, 3, 4].map(() => port?.feed(SECOND));
    for (const gate of [first, second, third, last]) {
      gate?.resolve();
      await Bun.sleep(0);
    }
    await Promise.all(feeds);
    expect(test.logged).toContain('voice.keywords.feed_given_up');
    await port?.feed(SECOND);
    expect(test.threads[0]?.requests.filter(request => request.kind === 'kws-feed')).toHaveLength(4);
  });

  test('an answered feed clears the count: refusals are given up only when they come in a row', async () => {
    const script: Script = { feedError: new Error('native abort') };
    const test = rig({ model: true, script });
    const port = await test.engine.open();
    await port?.feed(SECOND);
    await port?.feed(SECOND);
    script.feedError = undefined;
    await port?.feed(SECOND);
    script.feedError = new Error('native abort');
    await port?.feed(SECOND);
    await port?.feed(SECOND);
    expect(test.logged).not.toContain('voice.keywords.feed_given_up');
  });

  test('a model file that is not its pin is deleted and the stream runs without a spotter', async () => {
    const test = rig({ model: true });
    test.files.held.set('kws-encoder', bytesOf('encodex'));
    expect(await test.engine.open()).toBeUndefined();
    expect(test.files.held.has('kws-encoder')).toBe(false);
    expect(test.threads).toHaveLength(0);
  });

  test('a library that is not its pin is left alone (the speech engine says and fixes its own) and there is no port', async () => {
    const test = rig({ model: true });
    test.engineFiles.held.set(NATIVE_ADDON_ROLE, bytesOf('addox'));
    expect(await test.engine.open()).toBeUndefined();
    expect(test.engineFiles.held.has(NATIVE_ADDON_ROLE)).toBe(true);
  });

  test('a thread that will not load is not tried again until a restart', async () => {
    const test = rig({ model: true, script: { loadFails: true } });
    expect(await test.engine.open()).toBeUndefined();
    expect(await test.engine.open()).toBeUndefined();
    expect(test.threads).toHaveLength(1);
    expect(test.logged).toContain('voice.keywords.load_error');
  });

  test('a host that stops is started again at the next open, until it has stopped three times in a row', async () => {
    const test = rig({ model: true });
    for (let stops = 1; stops <= 3; stops += 1) {
      expect(await test.engine.open()).toBeDefined();
      test.threads.at(-1)?.end(`it stopped ${String(stops)}`);
    }
    expect(await test.engine.open()).toBeUndefined();
    expect(test.threads).toHaveLength(3);
    expect(test.logged).toContain('voice.keywords.given_up');
  });

  test('the idle timer ends the thread after releasing its handles; a later open loads again', async () => {
    const test = rig({ model: true });
    await test.engine.open();
    test.timers.fire();
    await Bun.sleep(0);
    await Bun.sleep(0);
    expect(test.threads[0]?.requests.map(request => request.kind)).toContain('release');
    expect(test.threads[0]?.terminated).toBe(true);
    expect(await test.engine.open()).toBeDefined();
    expect(test.threads).toHaveLength(2);
  });

  test('an unload while it loads ends that thread and hands the stream no port', async () => {
    let release: () => void = () => undefined;
    const test = rig({ model: true, script: { loadGate: new Promise<void>(resolve => (release = resolve)) } });
    const opened = test.engine.open();
    await Bun.sleep(0);
    await test.engine.unload();
    release();
    expect(await opened).toBeUndefined();
    expect(test.threads[0]?.terminated).toBe(true);
  });

  test('a worker that is gone when the handles are let go does not hold the unload or the reset', async () => {
    const test = rig({ model: true, script: { callsFail: true } });
    const port = await test.engine.open();
    await port?.reset();
    await test.engine.unload();
    expect(test.threads[0]?.terminated).toBe(true);
  });
});

describe('the speech engine hands out the spotter', () => {
  test('its keyword engine’s port, or none when it has no keyword engine', async () => {
    const port = { feed: async () => undefined, reset: async () => undefined, close: () => undefined };
    const withOne = new SpeechEngine({ keywords: { open: async () => port } } as never);
    expect(await withOne.spotter()).toBe(port);
    expect(await new SpeechEngine({} as never).spotter()).toBeUndefined();
  });
});
