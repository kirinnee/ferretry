import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { hostAllowed } from '@ferretry/kernel/manifest';
import { ENGINE_HOSTS } from '../../../contract/index.ts';
import { type EngineFile, KWS_FILES } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import { KeywordEngine } from '../../../daemon/lib/engine/keyword-engine.ts';
import type { EnginePathsPort, KeywordThread } from '../../../daemon/lib/engine/ports.ts';
import type { KeywordCall } from '../../../daemon/lib/engine/protocol.ts';
import { AFTER_CALL_UNLOAD } from '../../../daemon/lib/engine/stay.ts';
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
  url: `https://github.com/x/${role}`,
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
  /** What the disk says it has free; `undefined`: it cannot say. */
  free: number | undefined = undefined;
  constructor(private readonly dir: string) {}
  pathOf(file: { role: string }) {
    return `/state/voice/models/${this.dir}/${file.role}`;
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
}

class Timers {
  readonly pending: { readonly ms: number; readonly run: () => void; live: boolean }[] = [];
  after = (duration: unknown, run: () => void): (() => void) => {
    const timer = { ms: Number(duration), run, live: true };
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
  /** Why its engine let it go: what the log will say. */
  why: string | undefined;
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
  async terminate(why?: string) {
    this.why = why;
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
    /** Answers a download instead of the model's own host. */
    answer?: (url: string) => Response | Promise<Response>;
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
  const fields: unknown[] = [];
  const script = options.script ?? {};
  const engine = new KeywordEngine({
    http: {
      request: async url => {
        requested.push(url);
        if (options.answer !== undefined) return await options.answer(url);
        const role = url.split('/').at(-1) ?? '';
        return new Response(bytesOf(MODEL_TEXTS[role] ?? '') as BodyInit);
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
      info: (message, said) => {
        logged.push(message);
        fields.push(said);
      },
      warn: message => logged.push(message),
    },
  });
  return { engine, engineFiles, files, threads, timers, requested, logged, fields, script };
}

const SECOND = new Float32Array(16_000);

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

describe('what Settings says of a model that is not here', () => {
  const sizeBytes = MODEL.reduce((sum, file) => sum + file.bytes, 0);

  test('nothing when it is here, when the person switched it off, and when no native engine could run it', async () => {
    expect(await rig({ model: true }).engine.lacking()).toBeUndefined();
    expect(await rig({ enabled: false }).engine.lacking()).toBeUndefined();
    expect(await rig({ engine: false }).engine.lacking()).toBeUndefined();
  });

  test('missing, downloading, and nothing once it is here', async () => {
    const test = rig();
    expect(await test.engine.lacking()).toEqual({ state: 'missing', sizeBytes });
    test.engine.fetchAgain();
    expect(await test.engine.lacking()).toEqual({ state: 'downloading', sizeBytes });
    await test.engine.settled();
    expect(await test.engine.lacking()).toBeUndefined();
  });

  test('a download that fails is said, also after the hold; Try again does not wait for the hold', async () => {
    let up = false;
    const test = rig({
      answer: url => (up ? new Response(MODEL_TEXTS[url.split('/').at(-1) ?? '']) : new Response('', { status: 503 })),
    });
    test.engine.prefetch();
    await test.engine.settled();
    expect(await test.engine.lacking()).toEqual({ state: 'failed', sizeBytes });
    test.timers.fire();
    expect(await test.engine.lacking()).toEqual({ state: 'failed', sizeBytes });
    test.engine.fetchAgain();
    await test.engine.settled();
    expect(await test.engine.lacking()).toEqual({ state: 'failed', sizeBytes });
    up = true;
    test.engine.fetchAgain();
    await test.engine.settled();
    expect(await test.engine.lacking()).toBeUndefined();
    expect(await test.engine.open()).toBeDefined();
  });

  test('Try again pressed again and again is one download', async () => {
    const test = rig();
    for (let press = 0; press < 5; press += 1) test.engine.fetchAgain();
    await test.engine.settled();
    expect(test.requested).toHaveLength(MODEL.length);
    test.engine.fetchAgain();
    await test.engine.settled();
    expect(test.requested).toHaveLength(MODEL.length);
  });

  test('the line at the start names the state, and starts no download', async () => {
    const said = async (options: Parameters<typeof rig>[0]) => {
      const test = rig(options);
      await test.engine.report();
      expect(test.requested).toEqual([]);
      return test.fields.at(-1);
    };
    expect(await said({ model: true })).toEqual({ state: 'here' });
    expect(await said({})).toEqual({ state: 'missing' });
    expect(await said({ enabled: false })).toEqual({ state: 'off' });
    expect(await said({ engine: false })).toEqual({ state: 'no_native_engine' });
  });

  test('a disk that cannot be read is said as that at the start, and stops nothing', async () => {
    const test = rig();
    (test.files as { size: Files['size'] }).size = async () => {
      throw new Error('EIO');
    };
    await test.engine.report();
    expect(test.logged).toEqual(['voice.keywords.status']);
    expect(test.fields).toEqual([{ state: 'unreadable' }]);
    expect(test.requested).toEqual([]);
  });
});

describe('the host a release file is sent on to', () => {
  const CDN = 'https://release-assets.githubusercontent.com/github-production-release-asset/';
  const sentOn = (url: string, to: string): Response =>
    new Response(null, { status: 302, headers: { location: `${to}${url.split('/').at(-1)}` } });

  test('the model comes from it, and is used', async () => {
    const test = rig({
      answer: url => (url.startsWith(CDN) ? new Response(MODEL_TEXTS[url.split('/').at(-1) ?? '']) : sentOn(url, CDN)),
    });
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.requested.filter(url => url.startsWith(CDN))).toHaveLength(MODEL.length);
    expect(await test.engine.open()).toBeDefined();
  });

  test('another file from it, of the very same size, is not kept and not used', async () => {
    const test = rig({
      answer: url =>
        url.startsWith(CDN)
          ? new Response('x'.repeat(MODEL_TEXTS[url.split('/').at(-1) ?? '']?.length ?? 0))
          : sentOn(url, CDN),
    });
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.files.held.size).toBe(0);
    expect((await test.engine.lacking())?.state).toBe('failed');
    expect(await test.engine.open()).toBeUndefined();
    expect(test.threads).toHaveLength(0);
  });

  test('is GitHub and its release host: a step to any other host is refused by the guard every download goes through', () => {
    expect(hostAllowed('github.com', ENGINE_HOSTS)).toBe(true);
    expect(hostAllowed('release-assets.githubusercontent.com', ENGINE_HOSTS)).toBe(true);
    for (const other of [
      'objects.githubusercontent.com',
      'githubusercontent.com',
      'x.github.com',
      'release-assets.githubusercontent.com.example.com',
    ])
      expect(hostAllowed(other, ENGINE_HOSTS)).toBe(false);
  });

  test('no Voice file is fetched from the old source any more: no host of the list and no address of a pinned file names it', () => {
    expect((ENGINE_HOSTS as readonly string[]).some(host => host.includes('model' + 'scope'))).toBe(false);
    // The same five files as before, by size: a machine that has the model already keeps it (its pins did not move).
    expect(KWS_FILES).toHaveLength(5);
    expect(KWS_FILES.reduce((sum, file) => sum + file.bytes, 0)).toBe(6_038_918);
    for (const file of KWS_FILES) {
      expect(file.url.startsWith('https://github.com/kirinnee/litert-torch/releases/download/')).toBe(true);
      expect(hostAllowed(new URL(file.url).hostname, ENGINE_HOSTS)).toBe(true);
    }
  });

  test('a step to the same host over plain http is not taken', async () => {
    const plain = CDN.replace('https:', 'http:');
    const test = rig({
      answer: url =>
        url.startsWith(plain) ? new Response(MODEL_TEXTS[url.split('/').at(-1) ?? '']) : sentOn(url, plain),
    });
    test.engine.prefetch();
    await test.engine.settled();
    expect(test.requested.some(url => url.startsWith('http:'))).toBe(false);
    expect(test.files.held.size).toBe(0);
    expect((await test.engine.lacking())?.state).toBe('moved');
  });

  test('a step the guard refuses, and a file that is not there any more, are said as a place that has moved', async () => {
    const test = rig({
      answer: url => {
        const { hostname } = new URL(url);
        if (!hostAllowed(hostname, ENGINE_HOSTS))
          throw Object.assign(new Error(`${hostname} is not declared`), { name: 'PermissionError' });
        return sentOn(url, 'https://elsewhere.example.com/');
      },
    });
    test.engine.prefetch();
    await test.engine.settled();
    expect((await test.engine.lacking())?.state).toBe('moved');
    for (const status of [404, 410]) {
      const gone = rig({ answer: () => new Response('', { status }) });
      gone.engine.prefetch();
      await gone.engine.settled();
      expect((await gone.engine.lacking())?.state).toBe('moved');
    }
  });

  test('a full disk is said as one, and nothing is asked of the network', async () => {
    const test = rig();
    test.files.free = 1_000;
    test.engine.prefetch();
    await test.engine.settled();
    expect((await test.engine.lacking())?.state).toBe('no_disk');
    expect(test.requested).toEqual([]);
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
    expect(test.threads[0]).toMatchObject({ terminated: true, why: 'idle' });
    expect(await test.engine.open()).toBeDefined();
    expect(test.threads).toHaveLength(2);
  });

  test('told that the last call has ended, it leaves in one minute; one that is not loaded starts no timer', async () => {
    const test = rig({ model: true });
    const armed = () => test.timers.pending.filter(timer => timer.live).map(timer => timer.ms);
    test.engine.rest(AFTER_CALL_UNLOAD);
    expect(armed()).toEqual([]);
    await test.engine.open();
    test.engine.rest(AFTER_CALL_UNLOAD);
    expect(armed()).toEqual([Number(AFTER_CALL_UNLOAD)]);
    test.timers.fire();
    await Bun.sleep(5);
    expect(test.threads[0]).toMatchObject({ terminated: true, why: 'idle' });
  });

  test('hearing leaves memory: it leaves too, but never from under a stream that listens through it or is about to', async () => {
    let land: () => void = () => undefined;
    const test = rig({ model: true, script: { loadGate: new Promise<void>(resolve => (land = resolve)) } });
    const opening = test.engine.open();
    await Bun.sleep(0);
    await test.engine.leaveWithHearing('install');
    land();
    const port = await opening;
    const other = await test.engine.open();
    port?.close();
    port?.close();
    await test.engine.leaveWithHearing('install');
    expect(test.threads[0]?.terminated).toBe(false);
    other?.close();
    await test.engine.leaveWithHearing('install');
    expect(test.threads[0]).toMatchObject({ terminated: true, why: 'install' });
    expect(test.threads[0]?.requests.map(request => request.kind)).toContain('release');
  });

  test('an open that found no spotter does not hold the next one back', async () => {
    const test = rig({ engine: true, model: false });
    expect(await test.engine.open()).toBeUndefined();
    await test.engine.settled();
    (await test.engine.open())?.close();
    await test.engine.leaveWithHearing('install');
    expect(test.threads.map(thread => thread.terminated)).toEqual([true]);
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

  test('and tells it when hearing leaves memory, with the reason', async () => {
    const told: (string | undefined)[] = [];
    const engine = new SpeechEngine({
      keywords: {
        leaveWithHearing: async (why?: string) => {
          told.push(why);
        },
      },
    } as never);
    await engine.unload('install');
    expect(told).toEqual(['install']);
  });
});
