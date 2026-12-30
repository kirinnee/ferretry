import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { REPLY_SPEAKER_ID, ReplyVoiceViewSchema, VoiceEngineError } from '../../../contract/index.ts';
import { ChildStopped, INSTALL_MADE_ROOM, MadeRoom } from '../../../daemon/lib/native/stopped.ts';
import { REPLY_FILES, REPLY_ROLES, type ReplyFile } from '../../../daemon/lib/reply/catalog.ts';
import { AFTER_CALL_UNLOAD, IDLE_UNLOAD } from '../../../daemon/lib/engine/stay.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { type PaceDocument, ReplyPace } from '../../../daemon/lib/reply/pace.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import type { EnginePathsPort, ReplyThread } from '../../../daemon/lib/engine/ports.ts';
import type { ReplyCall } from '../../../daemon/lib/reply/protocol.ts';
import { warmRoutes } from '../../../daemon/lib/stream/warm.ts';
import { warmCall } from '../../support/daemon/warm-call.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';
import { nextTurn } from '../../support/turns.ts';

const BODY = new TextEncoder().encode('voice file');
const CATALOG: readonly ReplyFile[] = REPLY_ROLES.map(role => ({
  role,
  label: role,
  url: `https://huggingface.co/x/${role}`,
  bytes: BODY.byteLength,
  sha256: createHash('sha256').update(BODY).digest('hex'),
}));
const TOTAL = CATALOG.length * BODY.byteLength;

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>();
  windowed = false;
  free: number | undefined = undefined;
  pathOf(file: { role: string }) {
    return `/state/voice/models/kokoro/${file.role}`;
  }
  async freeBytes() {
    return this.free;
  }
  async size(file: { role: string }) {
    return this.held.get(file.role)?.byteLength;
  }
  async read(file: { role: string }) {
    const bytes = this.held.get(file.role);
    if (bytes === undefined || !this.windowed) return bytes?.slice();
    const larger = new Uint8Array(bytes.byteLength + 2);
    larger.set(bytes, 1);
    return larger.subarray(1, 1 + bytes.byteLength);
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

class FakeThread implements ReplyThread {
  readonly requests: ReplyCall[] = [];
  terminated = false;
  /** Why its engine let it go: what the log will say. */
  why: string | undefined;
  private ended: (() => void)[] = [];
  constructor(
    private readonly loadGate?: Promise<void>,
    private readonly failSpeak = false,
    private readonly failLoad = false,
    /** Seconds of work for one second of speech at normal speed. */
    private readonly factor: () => number = () => 3,
  ) {}
  async call(request: ReplyCall) {
    this.requests.push(request);
    if (this.terminated) throw new Error('stopped');
    switch (request.kind) {
      case 'load':
        await this.loadGate;
        if (this.failLoad) throw new Error('the voice would not load');
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 1700, memoryMb: 512 };
      case 'probe':
        return { id: 1, ok: true as const, kind: 'probe' as const, version: '2.0.3' };
      case 'release':
        return { id: 1, ok: true as const, kind: 'release' as const };
      case 'speak':
        if (this.failSpeak) throw new Error('speak crashed');
        // The worker's answer to a line with nothing it can say: no sound, and a count of what it left out.
        if (request.text === '日本。')
          return {
            id: 1,
            ok: true as const,
            kind: 'speak' as const,
            samples: new Float32Array(0),
            speakMs: 1,
            unspoken: 1,
          };
        // 16,000 samples = one second of sound, made in 3 s.
        return {
          id: 1,
          ok: true as const,
          kind: 'speak' as const,
          samples: new Float32Array(16_000).fill(0.1),
          speakMs: Math.round(
            this.factor() * 1000 * (this.factor() === 3 ? 1 : (request.stretch ?? request.speed ?? 1)),
          ),
        };
    }
  }
  async terminate(why?: string) {
    this.why = why;
    this.terminated = true;
    for (const listener of this.ended) listener();
  }
  onEnd(listener: () => void) {
    this.ended.push(listener);
  }
}

const paceOver = (kept: { document?: PaceDocument | undefined; now: number }) =>
  new ReplyPace(
    {
      read: async () => kept.document,
      write: async document => {
        kept.document = document;
      },
    },
    () => kept.now,
    { info: () => undefined },
  );

function build(
  options: {
    fetchStatus?: number;
    tamper?: boolean;
    freeDisk?: number;
    failSpeak?: boolean;
    failLoad?: boolean;
    speed?: () => number;
    /** Seconds of work for one second of speech at normal speed. */
    factor?: () => number;
    /** What was remembered of this computer before, and its clock: the engine then measures and remembers how fast it speaks. */
    pace?: { document?: PaceDocument | undefined; now: number };
  } = {},
) {
  const files = new Files();
  files.free = options.freeDisk;
  const hold: { gate?: Promise<void>; release?: () => void } = {};
  const threads: FakeThread[] = [];
  const timers: { delay: number; fn: () => void; cancelled: boolean }[] = [];
  const logged: string[] = [];
  const fields: string[] = [];
  const engine = new ReplyVoiceEngine({
    http: {
      request: async () =>
        options.fetchStatus !== undefined
          ? new Response('no', { status: options.fetchStatus })
          : new Response(options.tamper === true ? new TextEncoder().encode('voice fil!') : BODY),
    },
    files,
    machine: () => 'Studio Mac',
    ...(options.speed === undefined ? {} : { speed: options.speed }),
    ...(options.pace === undefined ? {} : { pace: paceOver(options.pace) }),
    clock: {
      after: (delay, fn) => {
        const timer = { delay, fn, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    },
    start: () => {
      const thread = new FakeThread(hold.gate, options.failSpeak === true, options.failLoad === true, options.factor);
      threads.push(thread);
      return thread;
    },
    log: {
      info: message => void logged.push(message),
      warn: (message, said) => {
        logged.push(message);
        fields.push(JSON.stringify(said ?? {}));
      },
    },
    catalog: CATALOG,
  });
  return { engine, files, threads, timers, logged, fields, hold };
}

/** An installed voice, nothing loaded. */
async function ready() {
  const built = build();
  await built.engine.install();
  await built.engine.settled();
  return built;
}

describe('the reply voice: the shipped catalog', () => {
  test('pins five files by size and hash, from the hosts the manifest declares', () => {
    expect(REPLY_FILES.map(file => file.role).sort()).toEqual([...REPLY_ROLES].sort());
    for (const file of REPLY_FILES) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(file.bytes).toBeGreaterThan(0);
      expect(['huggingface.co', 'cdn.jsdelivr.net']).toContain(new URL(file.url).hostname);
    }
    // Pinned to a commit and a version, never a moving name.
    expect(REPLY_FILES.find(file => file.role === 'model')?.url).toMatch(/\/resolve\/[0-9a-f]{40}\//u);
    expect(REPLY_FILES.find(file => file.role === 'runtime')?.url).toContain('sherpa-onnx@2.0.3');
    expect(REPLY_SPEAKER_ID).toBe(3);
  });
});

describe('the reply voice: install', () => {
  test('starts not installed, installs in the background, and is ready only after it spoke once; the proof leaves nothing loaded', async () => {
    const { engine, threads } = build();
    const empty = await engine.view();
    expect(ReplyVoiceViewSchema.parse(empty)).toMatchObject({
      state: 'not_installed',
      machine: 'Studio Mac',
      sizeBytes: TOTAL,
      doneBytes: 0,
      loaded: false,
    });
    expect((await engine.install()).state).toBe('installing');
    await engine.settled();
    const ready = ReplyVoiceViewSchema.parse(await engine.view());
    expect(ready).toMatchObject({ state: 'ready', doneBytes: TOTAL, loaded: false });
    expect(ready.selfTest).toEqual({ loadMs: 1700, speakMs: 3000, audioMs: 1000, realTimeFactor: 3, memoryMb: 512 });
    // Two short lines: the first one carries the warm-up, and the better one is what is shown.
    expect(threads[0]?.requests.map(request => request.kind)).toEqual(['load', 'speak', 'speak']);
    expect(threads[0]?.terminated).toBe(true);
  });

  test('a self-test that fails leaves nothing loaded and says so', async () => {
    const { engine, threads } = build({ failSpeak: true });
    await engine.install();
    await engine.settled();
    expect((await engine.view()).state).toBe('failed');
    expect(threads[0]?.terminated).toBe(true);
  });

  test('the voice process stops during the download: the failure says that, never the disk', async () => {
    const { engine, files } = build();
    files.put = async () => {
      throw new VoiceEngineError('write_failed', 'not saved', { cause: new ChildStopped('The voice host stopped.') });
    };
    await engine.install();
    await engine.settled();
    expect((await engine.view()).failure).toMatchObject({
      code: 'write_failed',
      sentence: 'The reply voice could not be saved, because the voice process on this machine stopped. Try again.',
    });
  });

  test('memory ran short for the ferrets during the download: the failure says that, and that Install goes on from there', async () => {
    const { engine, files } = build();
    files.put = async () => {
      throw new VoiceEngineError('write_failed', 'not saved', { cause: new MadeRoom() });
    };
    await engine.install();
    await engine.settled();
    expect((await engine.view()).failure).toMatchObject({ code: 'write_failed', sentence: INSTALL_MADE_ROOM });
  });

  test('too little free disk fails with no_disk and the installer’s own sentence, and downloads nothing', async () => {
    const { engine, files, threads } = build({ freeDisk: 5_000 });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.failure?.code).toBe('no_disk');
    expect(view.failure?.sentence).toContain('free disk space');
    expect(files.held.size).toBe(0);
    expect(threads).toHaveLength(0);
  });

  test('a second press while installing starts nothing new', async () => {
    const { engine } = build();
    await engine.install();
    await engine.install();
    await engine.settled();
    expect((await engine.view()).state).toBe('ready');
  });

  test('a tampered download is refused (hash_mismatch) and nothing of it is kept', async () => {
    const { engine, files } = build({ tamper: true });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.failure?.code).toBe('hash_mismatch');
    expect(view.failure?.sentence).toContain('nothing was kept');
    expect(files.held.size).toBe(0);
  });

  test('an unreachable server fails with download_failed and says what to do', async () => {
    const { engine } = build({ fetchStatus: 503 });
    await engine.install();
    await engine.settled();
    expect((await engine.view()).failure).toMatchObject({ code: 'download_failed' });
  });
});

describe('the reply voice: use', () => {
  test('speaks with the one speaker, loading once however many lines', async () => {
    const { engine, threads } = await ready();
    const made = await engine.speak('Let me check.');
    expect(made.samples).toHaveLength(16_000);
    expect(made.speakMs).toBe(3000);
    await engine.speak('And again.');
    expect(threads).toHaveLength(2);
    expect(threads[1]?.requests.filter(request => request.kind === 'load')).toHaveLength(1);
    const speaks = threads[1]?.requests.filter(request => request.kind === 'speak') ?? [];
    expect(speaks).toEqual([
      { kind: 'speak', text: 'Let me check.', speaker: REPLY_SPEAKER_ID },
      { kind: 'speak', text: 'And again.', speaker: REPLY_SPEAKER_ID },
    ]);
  });

  test("the computer's voice speed rides each line, read at that line, and the install's own proof stays at 1.0", async () => {
    let speed = 1.5;
    const built = build({ speed: () => speed });
    await built.engine.install();
    await built.engine.settled();
    // The install's proof line is spoken at 1.0 whatever the setting: its "× the time it lasts" is the voice's.
    const proof = built.threads[0]?.requests.filter(request => request.kind === 'speak') ?? [];
    expect(proof).toHaveLength(2);
    for (const line of proof) {
      expect(line).not.toHaveProperty('speed');
      expect(line).not.toHaveProperty('stretch');
    }
    await built.engine.speak('First.');
    speed = 0.8; // changed in Settings: the next sentence, no restart
    await built.engine.speak('Second.');
    const speaks = built.threads.flatMap(thread => thread.requests).filter(request => request.kind === 'speak');
    expect(speaks.slice(-2)).toEqual([
      { kind: 'speak', text: 'First.', speaker: REPLY_SPEAKER_ID, stretch: 1.5 },
      { kind: 'speak', text: 'Second.', speaker: REPLY_SPEAKER_ID, speed: 0.8 },
    ]);
    expect(built.threads.flatMap(thread => thread.requests).filter(request => request.kind === 'load')).toHaveLength(
      built.threads.length,
    ); // one load per thread: the speed never reloads the voice
  });

  test('a computer that cannot keep up speaks at the speed it can hold, and the view says which', async () => {
    let speed = 4;
    const built = build({ speed: () => speed });
    await built.engine.install();
    await built.engine.settled();
    expect(await built.engine.view()).not.toHaveProperty('keepsUpTo'); // nothing measured yet
    await built.engine.speak('First.'); // one second heard, 3 s of work: the fake is far too slow for four times
    await built.engine.speak('Second.');
    const speaks = built.threads.flatMap(thread => thread.requests).filter(request => request.kind === 'speak');
    expect(speaks.slice(-2)).toEqual([
      { kind: 'speak', text: 'First.', speaker: REPLY_SPEAKER_ID, stretch: 4 },
      { kind: 'speak', text: 'Second.', speaker: REPLY_SPEAKER_ID, stretch: 1.1 },
    ]);
    expect((await built.engine.view()).keepsUpTo).toBe(1);
    speed = 1;
    expect(await built.engine.view()).not.toHaveProperty('keepsUpTo');
  });

  test('a line the voice can say nothing of is no sound and one log line with a count and a reason, never the words', async () => {
    const { engine, logged, fields } = await ready();
    const made = await engine.speak('日本。');
    expect(made.samples).toHaveLength(0);
    expect(logged).toContain('voice.reply.unspoken');
    expect(fields.join(' ')).toContain('"words":1');
    expect(fields.join(' ')).toContain('so it was skipped');
    expect(fields.join(' ')).not.toContain('日本');
    await engine.speak('Let me check.');
    expect(logged.filter(message => message === 'voice.reply.unspoken')).toHaveLength(1);
  });

  test('the model is read by its path, never sent: only the runtime crosses to the worker', async () => {
    const { engine, threads } = await ready();
    await engine.warm();
    const load = threads[1]?.requests[0];
    expect(load).toMatchObject({
      kind: 'load',
      paths: {
        model: '/state/voice/models/kokoro/model',
        voices: '/state/voice/models/kokoro/voices',
        tokens: '/state/voice/models/kokoro/tokens',
        lexicon: '/state/voice/models/kokoro/lexicon',
      },
    });
    expect((await engine.view()).loaded).toBe(true);
  });

  test('is unloaded ten idle minutes after the last use, and loads again on the next', async () => {
    const { engine, timers, threads } = await ready();
    await engine.speak('One.');
    const last = timers.filter(timer => !timer.cancelled).at(-1);
    expect(last?.delay).toBe(IDLE_UNLOAD);
    last?.fn();
    await Promise.resolve();
    expect(threads[1]?.terminated).toBe(true);
    expect([threads[0]?.why, threads[1]?.why]).toEqual(['tested', 'idle']);
    expect((await engine.view()).loaded).toBe(false);
    await engine.speak('Two.');
    expect(threads).toHaveLength(3);
  });

  test('a call that is opened and then refused the microphone: two quick presses load the voice once, and it leaves memory after the idle time', async () => {
    const { engine, timers, threads } = await ready();
    const loadsBefore = threads.length;
    const press = warmRoutes({
      engine: { view: async () => ({ state: 'ready' }) as never, warm: async () => undefined },
      reply: engine,
      log: { info: () => undefined },
    })['POST /v1/voice/warm'];
    await press(warmCall());
    await press(warmCall());
    await engine.warm(); // joins the same load, so it is over here
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(threads).toHaveLength(loadsBefore + 1);
    expect((await engine.view()).loaded).toBe(true);
    const armed = timers.filter(timer => !timer.cancelled);
    expect(armed.map(timer => timer.delay)).toEqual([IDLE_UNLOAD]);
    armed[0]?.fn();
    await Promise.resolve();
    expect(threads.at(-1)?.terminated).toBe(true);
    expect((await engine.view()).loaded).toBe(false);
  });

  test('a call opened while speech is being removed loads nothing: no worker reads files that are going away', async () => {
    const { engine, files, threads } = await ready();
    let letGo = (): void => undefined;
    const held = new Promise<void>(resolve => {
      letGo = resolve;
    });
    const remove = files.remove.bind(files);
    files.remove = async file => {
      await held;
      await remove(file);
    };
    const loadsBefore = threads.length;
    const removing = engine.remove();
    const logged: unknown[] = [];
    await warmRoutes({
      engine: { view: async () => ({ state: 'ready' }) as never, warm: async () => undefined },
      reply: engine,
      log: { info: (_message, fields) => void logged.push(fields) },
    })['POST /v1/voice/warm'](warmCall());
    await new Promise(resolve => setTimeout(resolve, 0));
    letGo();
    expect((await removing).state).toBe('not_installed');
    expect(threads).toHaveLength(loadsBefore);
    expect(logged).toHaveLength(1);
    expect((await engine.view()).loaded).toBe(false);
  });

  test('an Install that began after the route read "ready": the early load is not let in, and the Install proves its own', async () => {
    const { engine, files, threads } = await ready();
    let letGo = (): void => undefined;
    const held = new Promise<void>(resolve => {
      letGo = resolve;
    });
    const verify = files.verify.bind(files);
    files.verify = async wanted => {
      await held;
      return await verify(wanted);
    };
    const loadsBefore = threads.length;
    await engine.install();
    // Raced with the page's next moment: a load that is let in would wait for the held files for ever.
    const early = engine.warm({ early: true }).then(
      () => 'loaded',
      (error: VoiceEngineError) => error.code,
    );
    const waited = new Promise(resolve => setTimeout(() => resolve('waits'), 10));
    const answer = await Promise.race([early, waited]);
    letGo();
    expect(answer).toBe('not_ready');
    expect(threads).toHaveLength(loadsBefore);
    await engine.settled();
    expect(await engine.view()).toMatchObject({ state: 'ready' });
    // Once it is over the next call's early load is let in.
    const after = threads.length;
    await engine.warm({ early: true });
    expect(threads).toHaveLength(after + 1);
    expect((await engine.view()).loaded).toBe(true);
  });

  test('told that the last call has ended, it leaves in one minute; one that is held, or not loaded, starts no timer', async () => {
    const { engine, timers, threads } = await ready();
    const armed = () => timers.filter(timer => !timer.cancelled).map(timer => timer.delay);
    engine.rest(AFTER_CALL_UNLOAD);
    const release = engine.hold();
    await engine.warm();
    engine.rest(AFTER_CALL_UNLOAD);
    expect(armed()).toEqual([]);
    release();
    engine.rest(AFTER_CALL_UNLOAD);
    expect(armed()).toEqual([AFTER_CALL_UNLOAD]);
    timers.at(-1)?.fn();
    await Promise.resolve();
    expect(threads.at(-1)).toMatchObject({ terminated: true, why: 'idle' });
    expect((await engine.speak('Yes.')).samples.length).toBeGreaterThan(0);
  });

  test('one that only rests makes room for hearing, and the streams that hold it are told; one that loads, installs or is not there does not', async () => {
    const { engine, threads, hold } = await ready();
    expect(await engine.giveWay()).toBe(false);
    hold.gate = new Promise<void>(resolve => {
      hold.release = resolve;
    });
    const loading = engine.warm();
    await Bun.sleep(0);
    expect(await engine.giveWay()).toBe(false);
    hold.release?.();
    await loading;
    const told: string[] = [];
    const [first, second] = [engine.hold(() => void told.push('first')), engine.hold(() => void told.push('second'))];
    first();
    expect(await engine.giveWay()).toBe(true);
    // Its own reason ends the voice host as well, and with it what the model leaves behind.
    expect(threads.at(-1)).toMatchObject({ terminated: true, why: 'pick' });
    expect([told, (await engine.view()).loaded]).toEqual([['second'], false]);
    second();
    await engine.warm();
    await engine.install();
    expect(await engine.giveWay()).toBe(false);
    await engine.settled();
  });

  test('an open voice stream keeps the voice loaded: no idle timer runs while it holds, and the ten minutes start when it lets go', async () => {
    const { engine, timers, threads } = await ready();
    const release = engine.hold();
    await engine.warm();
    await engine.speak('One.');
    await engine.speak('Two.');
    // Thirty minutes of an open stream: nothing is armed that could unload it.
    expect(timers.filter(timer => !timer.cancelled)).toHaveLength(0);
    expect(threads[1]?.terminated).toBe(false);
    expect((await engine.view()).loaded).toBe(true);
    release();
    release();
    const armed = timers.filter(timer => !timer.cancelled);
    expect(armed).toHaveLength(1);
    expect(armed[0]?.delay).toBe(IDLE_UNLOAD);
    armed[0]?.fn();
    await Promise.resolve();
    expect(threads[1]?.terminated).toBe(true);
    expect((await engine.view()).loaded).toBe(false);
  });

  test('a hold taken after the voice was used cancels the idle timer already running, and two streams hold until both end', async () => {
    const { engine, timers } = await ready();
    await engine.speak('One.');
    expect(timers.filter(timer => !timer.cancelled)).toHaveLength(1);
    const first = engine.hold();
    const second = engine.hold();
    expect(timers.filter(timer => !timer.cancelled)).toHaveLength(0);
    first();
    expect(timers.filter(timer => !timer.cancelled)).toHaveLength(0);
    second();
    expect(timers.filter(timer => !timer.cancelled)).toHaveLength(1);
  });

  test('one that is loaded when the person removes it is let go for that reason', async () => {
    const { engine, threads } = await ready();
    await engine.speak('One.');
    await engine.remove();
    expect(threads.at(-1)).toMatchObject({ terminated: true, why: 'removed' });
  });

  test('every use re-arms the idle timer', async () => {
    const { engine, timers } = await ready();
    await engine.speak('One.');
    const before = timers.filter(timer => !timer.cancelled).length;
    await engine.speak('Two.');
    expect(timers.filter(timer => !timer.cancelled)).toHaveLength(before);
  });

  test('a worker that dies is forgotten, so the next line starts a fresh one', async () => {
    const { engine, threads } = await ready();
    await engine.speak('One.');
    await threads[1]?.terminate();
    expect((await engine.view()).loaded).toBe(false);
    await engine.speak('Two.');
    expect(threads).toHaveLength(3);
  });

  test('before install it is not_ready and starts no thread; a half-installed set is not ready either', async () => {
    const { engine, threads, files } = build();
    await expect(engine.speak('One.')).rejects.toMatchObject({ code: 'not_ready' });
    files.held.set('runtime', BODY);
    await expect(engine.warm()).rejects.toMatchObject({ code: 'not_ready' });
    expect(threads).toHaveLength(0);
  });

  test('a model changed on disk at the same size is refused and deleted, and no thread is started', async () => {
    const built = build();
    for (const file of CATALOG) built.files.held.set(file.role, BODY);
    built.files.held.set('model', new TextEncoder().encode('voice fil!'));
    await expect(built.engine.warm()).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(built.files.held.has('model')).toBe(false);
    expect(built.threads).toHaveLength(0);
  });

  test('a runtime whose file vanished between the size check and the hash is not the pin: refused and deleted', async () => {
    const built = build();
    for (const file of CATALOG) built.files.held.set(file.role, BODY);
    built.files.verify = async wanted => wanted.filter(file => file.role === 'runtime');
    await expect(built.engine.warm()).rejects.toMatchObject({ code: 'hash_mismatch' });
    expect(built.threads).toHaveLength(0);
  });

  test('a catalog with no runtime line is not_ready', async () => {
    const files = new Files();
    for (const file of CATALOG) files.held.set(file.role, BODY);
    const engine = new ReplyVoiceEngine({
      http: { request: async () => new Response(BODY) },
      files,
      clock: { after: () => () => undefined },
      machine: () => 'm',
      start: () => new FakeThread(),
      log: { info: () => undefined, warn: () => undefined },
      catalog: CATALOG.filter(file => file.role !== 'runtime'),
    });
    await expect(engine.warm()).rejects.toMatchObject({ code: 'not_ready' });
  });

  test('remove unloads, deletes every file, and refuses while installing', async () => {
    const { engine, files, threads } = await ready();
    await engine.speak('One.');
    expect(await engine.remove()).toMatchObject({ state: 'not_installed', doneBytes: 0, loaded: false });
    expect(files.held.size).toBe(0);
    expect(threads[1]?.terminated).toBe(true);
    const busy = build();
    await busy.engine.install();
    await expect(busy.engine.remove()).rejects.toBeInstanceOf(VoiceEngineError);
    await busy.engine.settled();
  });

  test('a speak reply of the wrong kind is a load failure, not a crash', async () => {
    const { engine, threads } = await ready();
    await engine.warm();
    const thread = threads[1] as FakeThread;
    thread.call = async () => ({ id: 1, ok: true as const, kind: 'load' as const, loadMs: 1, memoryMb: 1 });
    await expect(engine.speak('One.')).rejects.toMatchObject({ code: 'load_failed' });
  });
});

describe('the reply voice: a voice that will not start', () => {
  test('says what to do in the line and keeps what the engine said behind the (i)', async () => {
    const { engine } = build({ failLoad: true });
    await engine.install();
    await engine.settled();
    const view = await engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.code).toBe('load_failed');
    expect(view.failure?.sentence).toContain('Try again');
    expect(view.failure?.sentence).not.toContain('would not load');
    expect(view.failure?.detail).toContain('the voice would not load');
  });
});

describe('the reply voice: loading', () => {
  test('a worker that cannot load is ended, and the caller is told load_failed', async () => {
    const built = build({ failLoad: true });
    for (const file of CATALOG) built.files.held.set(file.role, BODY);
    await expect(built.engine.speak('One.')).rejects.toMatchObject({ code: 'load_failed' });
    expect(built.threads[0]?.terminated).toBe(true);
    expect(built.logged).toContain('voice.reply.load_error');
    expect((await built.engine.view()).loaded).toBe(false);
  });

  test('bytes read as a window into a larger buffer are copied out before they are handed over', async () => {
    const built = build();
    for (const file of CATALOG) built.files.held.set(file.role, BODY);
    built.files.windowed = true;
    expect((await built.engine.speak('One.')).samples).toHaveLength(16_000);
  });
});

describe('the reply voice: a load that is overtaken', () => {
  async function held() {
    const built = build();
    await built.engine.install();
    await built.engine.settled();
    built.hold.gate = new Promise<void>(resolve => {
      built.hold.release = resolve;
    });
    return built;
  }
  const flush = async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  };

  test('unload during a load: the loading worker ends itself and nothing is published', async () => {
    const { engine, threads, hold } = await held();
    const call = engine.speak('One.').catch((error: unknown) => error);
    await flush();
    await engine.unload();
    hold.release?.();
    expect(await call).toMatchObject({ code: 'not_ready' });
    expect(threads[1]?.terminated).toBe(true);
    expect((await engine.view()).loaded).toBe(false);
  });

  test('an unload before the files are even hashed stops that load without starting a worker', async () => {
    const built = build();
    await built.engine.install();
    await built.engine.settled();
    const real = built.files.verify.bind(built.files);
    built.files.verify = async wanted => {
      await built.engine.unload();
      return await real(wanted);
    };
    await expect(built.engine.warm()).rejects.toMatchObject({ code: 'not_ready' });
    expect(built.threads).toHaveLength(1);
  });

  test('a call made after the unload starts ONE fresh load, once the overtaken one has ended: never two at once', async () => {
    const { engine, threads, hold } = await held();
    const first = engine.speak('One.').catch((error: unknown) => error);
    await flush();
    await engine.unload();
    const second = engine.speak('Two.');
    await flush();
    expect(threads).toHaveLength(2); // the overtaken worker still holds its model
    hold.release?.();
    expect(await first).toMatchObject({ code: 'not_ready' });
    expect((await second).samples).toHaveLength(16_000);
    expect(threads.map(thread => thread.terminated)).toEqual([true, true, false]);
  });

  test('a Cancel in the same moment as Install, after an earlier Remove, deletes nothing of the working voice', async () => {
    const { engine, files } = await ready();
    await engine.remove();
    await engine.install();
    await engine.settled();
    const pressed = engine.install();
    const view = await engine.cancelInstall();
    await pressed;
    expect(files.held.size).toBe(CATALOG.length);
    expect(view).toMatchObject({ state: 'ready' });
  });

  test('a Cancel while Install still waits for a Remove ends as cancelled, and the Remove goes on', async () => {
    const { engine, files } = await ready();
    const gate = Promise.withResolvers<void>();
    const remove = files.remove.bind(files);
    files.remove = async file => {
      await gate.promise;
      await remove(file);
    };
    const removing = engine.remove();
    await engine.install();
    const cancelled = engine.cancelInstall();
    gate.resolve();
    await removing;
    expect(await cancelled).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect(files.held.size).toBe(0);
  });

  test('a Cancel while the proof lets go of its voice is still a Cancel: what the Install saved is deleted', async () => {
    const { engine, files, threads, hold } = build();
    const loads = Promise.withResolvers<void>();
    hold.gate = loads.promise;
    await engine.install();
    const until = async (seen: () => boolean): Promise<void> => {
      for (let turn = 0; turn < 200 && !seen(); turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    };
    await until(() => threads.length === 1);
    const thread = threads[0] as FakeThread;
    const ends = Promise.withResolvers<void>();
    const terminate = thread.terminate.bind(thread);
    let ending = false;
    thread.terminate = async () => {
      ending = true;
      await ends.promise;
      await terminate();
    };
    loads.resolve();
    await until(() => ending);
    expect(ending).toBe(true);
    const cancelled = engine.cancelInstall();
    ends.resolve();
    expect(await cancelled).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect(files.held.size).toBe(0);
  });

  test('a Cancel deletes nothing under a load that is still landing: the files go once it has ended', async () => {
    const { engine, files, threads, hold } = build();
    hold.gate = new Promise<void>(resolve => {
      hold.release = resolve;
    });
    const until = async (seen: () => boolean): Promise<void> => {
      for (let turn = 0; turn < 200 && !seen(); turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    };
    const saved = Promise.withResolvers<void>();
    const put = files.put.bind(files);
    // The last file is down, and a call begins to load the engine before the Install goes on.
    files.put = async (file, chunks) => {
      await put(file, chunks);
      if (files.held.size < CATALOG.length) return;
      void engine.warm().catch(() => undefined);
      await until(() => threads.length === 1);
      saved.resolve();
      await until(() => cancelling);
    };
    let cancelling = false;
    await engine.install();
    await saved.promise;
    expect(threads).toHaveLength(1);
    const cancelled = engine.cancelInstall();
    cancelling = true;
    for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(files.held.size).toBe(CATALOG.length);
    hold.release?.();
    expect(await cancelled).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect(threads[0]?.terminated).toBe(true);
    expect(files.held.size).toBe(0);
  });

  test('an overtaken load that never lands holds the next one only until its limit', async () => {
    const { engine, threads, hold, timers } = await held();
    void engine.speak('One.').catch(() => undefined);
    await flush();
    await engine.unload();
    const limit = timers.filter(timer => !timer.cancelled).at(-1);
    expect(limit?.delay).toBeLessThan(IDLE_UNLOAD);
    delete hold.gate;
    const second = engine.speak('Two.');
    await flush();
    expect(threads).toHaveLength(2);
    limit?.fn();
    expect((await second).samples).toHaveLength(16_000);
    expect(threads).toHaveLength(3);
  });

  test('an Install pressed while an early load waits for an overtaken one keeps that early load out', async () => {
    const { engine, threads, hold } = await held();
    void engine.speak('One.').catch(() => undefined);
    await flush();
    await engine.unload();
    const early = engine.warm({ early: true }).then(
      () => 'loaded',
      (error: VoiceEngineError) => error.code,
    );
    await flush();
    await engine.install();
    delete hold.gate;
    hold.release?.();
    expect(await early).toBe('not_ready');
    await engine.settled();
    expect(await engine.view()).toMatchObject({ state: 'ready', loaded: false });
    // The first proof, the overtaken load and this Install's own proof: the early load started no worker.
    expect(threads).toHaveLength(3);
  });

  test('a second unload while a load waits is waited for as well: the load that follows is alone', async () => {
    const { engine, threads, hold } = await held();
    void engine.speak('One.').catch(() => undefined);
    await flush();
    await engine.unload();
    const waiting = engine.warm();
    let gone = false;
    const again = engine.unload().then(() => {
      gone = true;
    });
    let free = false;
    const freed = engine.freed().then(() => {
      free = true;
    });
    await flush();
    expect(threads).toHaveLength(2);
    expect(gone).toBe(false); // its caller may delete files the ending voice still has open
    expect(free).toBe(false); // a call that wants to load is told only when nothing is ending any more
    hold.release?.();
    await again;
    await freed;
    await waiting;
    expect(threads.map(thread => thread.terminated)).toEqual([true, true, false]);
  });

  test('Remove leaves the files of a load that is still landing until it has ended, and an Install pressed meanwhile begins after it', async () => {
    const { engine, files, threads, hold } = await held();
    void engine.speak('One.').catch(() => undefined);
    await flush();
    const removing = engine.remove();
    await flush();
    expect(files.held.size).toBe(CATALOG.length);
    await engine.install();
    await flush();
    delete hold.gate;
    hold.release?.();
    await removing;
    await engine.settled();
    // Every file is there again: the Install did not take the old ones for its own and then lose them to the Remove.
    expect(files.held.size).toBe(CATALOG.length);
    expect(await engine.view()).toMatchObject({ state: 'ready' });
    expect(threads[1]?.terminated).toBe(true);
  });
});

describe('the reply voice: a computer too slow to speak', () => {
  const HOUR = 3_600_000;
  /** An installed voice on a computer of this speed, with a memory of its own. */
  const computer = async (factor: number, speed = 1) => {
    const kept: { document?: PaceDocument | undefined; now: number } = { now: 1_000_000_000 };
    const at = { factor };
    const built = build({ factor: () => at.factor, speed: () => speed, pace: kept });
    await built.engine.install();
    await built.engine.settled();
    const loads = () => built.threads.flatMap(thread => thread.requests).filter(each => each.kind === 'load').length;
    /** One call of 31 lines (30 of them count: the first one after a load does not). */
    const call = async () => {
      const release = built.engine.hold();
      for (let line = 0; line < 31; line += 1) await built.engine.speak('Let me check.');
      release();
      await nextTurn();
    };
    return { ...built, kept, at, loads, call };
  };

  test('the line of the Install at 1.0 or more: the view says so, and a call loads nothing', async () => {
    const r = await computer(1.2);
    expect(ReplyVoiceViewSchema.parse(await r.engine.view()).tooSlow).toBe(true);
    const before = r.loads();
    for (const when of [undefined, { early: true as const }])
      await expect(r.engine.warm(when)).rejects.toMatchObject({ code: 'too_slow' });
    expect(r.loads()).toBe(before);
    // The person wants it anyway: it loads and speaks.
    await r.engine.warm({ anyway: true });
    expect(r.loads()).toBe(before + 1);
  });

  test('a fast computer: nothing is said, nothing measured again, one load', async () => {
    const r = await computer(0.3);
    expect(await r.engine.view()).not.toHaveProperty('tooSlow');
    await r.engine.warm();
    expect(r.threads.at(-1)?.requests.map(each => each.kind)).toEqual(['load']);
  });

  test('one call at 1.1 makes it slow for the next one; the first piece after a load does not count', async () => {
    const r = await computer(0.3);
    const release = r.engine.hold();
    r.at.factor = 60;
    await r.engine.speak('The first piece carries the warm-up.');
    r.at.factor = 0.3;
    for (let line = 0; line < 30; line += 1) await r.engine.speak('Let me check.');
    release();
    await nextTurn();
    expect(await r.engine.view()).not.toHaveProperty('tooSlow');
    r.at.factor = 1.1;
    await r.call();
    expect((await r.engine.view()).tooSlow).toBe(true);
    await expect(r.engine.warm()).rejects.toMatchObject({ code: 'too_slow' });
  });

  test('two streams open at once are one call, judged when the last one ends', async () => {
    const r = await computer(0.3);
    r.at.factor = 1.2;
    const [one, two] = [r.engine.hold(), r.engine.hold()];
    for (let line = 0; line < 31; line += 1) await r.engine.speak('Let me check.');
    one();
    await nextTurn();
    expect(await r.engine.view()).not.toHaveProperty('tooSlow');
    two();
    await nextTurn();
    expect((await r.engine.view()).tooSlow).toBe(true);
  });

  test('a line said with no call open (a test in Settings) judges nothing', async () => {
    const r = await computer(0.3);
    r.at.factor = 1.5;
    for (let line = 0; line < 40; line += 1) await r.engine.speak('Let me check.');
    r.engine.hold()();
    await nextTurn();
    expect(await r.engine.view()).not.toHaveProperty('tooSlow');
  });

  test('an old "slow" is measured again as a call opens, once for all who ask: through at 0.5, still slow at 0.8', async () => {
    for (const [factor, speaks] of [
      [0.5, true],
      [0.8, false],
    ] as const) {
      const r = await computer(0.3);
      r.at.factor = 1.2;
      await r.call();
      await r.engine.unload();
      r.kept.now += HOUR;
      r.at.factor = factor;
      const [early, stream] = await Promise.allSettled([r.engine.warm({ early: true }), r.engine.warm()]);
      expect([early?.status, stream?.status]).toEqual(speaks ? ['fulfilled', 'fulfilled'] : ['rejected', 'rejected']);
      expect(r.threads.at(-1)?.requests.map(each => each.kind)).toEqual(['load', 'speak', 'speak']);
      expect((await r.engine.view()).tooSlow).toBe(speaks ? undefined : true);
    }
  });

  test('a computer at 0.75 and a person who listens at 1.25: the voice slows down first, stays ahead of the ear, and is never called too slow', async () => {
    const r = await computer(0.75, 1.25);
    const release = r.engine.hold();
    const heard: number[] = [];
    for (let line = 0; line < 60; line += 1) {
      const made = await r.engine.speak('Let me check.');
      heard.push(made.speakMs / (made.samples.length / 16)); // work per second HEARD: from 1 on there are gaps
    }
    release();
    await nextTurn();
    expect(Math.max(...heard.slice(2))).toBeLessThan(0.86);
    expect(await r.engine.view()).not.toHaveProperty('tooSlow');
    await r.engine.warm();
  });
});
