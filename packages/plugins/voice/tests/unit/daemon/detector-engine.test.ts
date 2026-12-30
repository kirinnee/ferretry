import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { VoiceSpan } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { DetectorEngine, type DetectorFiles } from '../../../daemon/lib/engine/detector-engine.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { EnginePathsPort, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES, type SpeechCall } from '../../../daemon/lib/engine/protocol.ts';
import { NATIVE_ADDON_ROLE, type NativeParts, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * The native engine's voice detector on a thread of its own, against fake threads: the DECISIONS (which thread answers a pause
 * check, that a decode in flight never holds it, when the engine's own thread takes over again), never Silero itself.
 */

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
/** What each pinned file holds on disk. */
const TEXTS = new Map<string, string>();
const pin = (role: string, text: string): EngineFile => {
  TEXTS.set(role, text);
  return {
    role,
    label: role,
    url: `https://huggingface.co/x/${role}`,
    bytes: bytesOf(text).byteLength,
    sha256: createHash('sha256').update(bytesOf(text)).digest('hex'),
  };
};

const TARGET: NativeTarget = {
  key: 'test-x64',
  files: [pin(NATIVE_ADDON_ROLE, 'addon'), pin('libsherpa-onnx-c-api.so', 'c api')],
};
const NATIVE: NativeParts = { target: TARGET, threads: () => 4, platform: 'test-x64' };
const CATALOG: readonly EngineFile[] = LOAD_ROLES.map(role => pin(role, `speech ${role}`));

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>();
  pathOf(file: { role: string }) {
    return `/state/voice/models/test/${file.role}`;
  }
  async freeBytes() {
    return undefined;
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

const SPANS: readonly VoiceSpan[] = [{ start: 100, end: 900 }];
const OWN_SPANS: readonly VoiceSpan[] = [{ start: 1, end: 2 }];

interface Script {
  /** Every detect on this thread is refused. */
  detectFails?: boolean;
  /** The host ends (on its own, saying why) the moment a detect arrives. */
  stopOnDetect?: boolean;
  /** The load is refused. */
  loadFails?: boolean;
  /** A transcribe answers only when this resolves (a long decode in flight). */
  decodeGate?: Promise<void>;
  /** The load answers only when this resolves (the thread is still starting). */
  loadGate?: Promise<void>;
  /** A detect answers only when this resolves (a check in flight). */
  detectGate?: Promise<void> | undefined;
  /** The release is refused. */
  releaseFails?: boolean;
}

class ThreadFake implements SpeechThread {
  readonly requests: SpeechCall[] = [];
  terminated = false;
  private listeners: ((stopped?: string) => void)[] = [];
  constructor(
    private readonly script: Script,
    private readonly spans: readonly VoiceSpan[],
  ) {}
  async call(request: SpeechCall) {
    this.requests.push(request);
    if (this.terminated) throw new ChildStopped('stopped');
    switch (request.kind) {
      case 'load':
        await this.script.loadGate;
        if (this.script.loadFails) throw new Error('the voice model would not build');
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 20, memoryMb: 40 };
      case 'transcribe':
        await this.script.decodeGate;
        return { id: 1, ok: true as const, kind: 'transcribe' as const, text: 'hello', decodeMs: 900 };
      case 'detect':
        if (this.script.detectGate !== undefined) {
          await this.script.detectGate;
          if (this.terminated) throw new ChildStopped('stopped');
        }
        if (this.script.stopOnDetect) {
          this.end('it crashed (SIGSEGV)');
          throw new ChildStopped('it crashed (SIGSEGV)');
        }
        if (this.script.detectFails) throw new Error('native abort');
        return { id: 1, ok: true as const, kind: 'detect' as const, spans: this.spans };
      case 'release':
        if (this.script.releaseFails) throw new Error('the handles would not let go');
        return { id: 1, ok: true as const, kind: 'release' as const };
      case 'probe':
        return { id: 1, ok: true as const, kind: 'probe' as const, version: 'x' };
      default:
        throw new Error('not used here');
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
  get kinds(): string[] {
    return this.requests.map(request => request.kind);
  }
}

const FILES: DetectorFiles = {
  'ort-wasm': { path: '/p/ort-wasm', bytes: 1, sha256: 'a' },
  vad: { path: '/p/vad', bytes: 2, sha256: 'b' },
};

/** A clock whose timers fire only when a test says so: no real timers anywhere. */
class TimerClock {
  readonly waits: number[] = [];
  private readonly timers: { fn: () => void; live: boolean }[] = [];
  after = (delay: number, fn: () => void): (() => void) => {
    const timer = { fn, live: true };
    this.waits.push(delay);
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  };
  /** Every timer still waiting fires now. */
  elapse(): void {
    for (const timer of this.timers) {
      if (!timer.live) continue;
      timer.live = false;
      timer.fn();
    }
  }
}

function detectorRig(script: Script = {}, clock: Pick<TimerClock, 'after'> = { after: () => () => undefined }) {
  const threads: ThreadFake[] = [];
  const logged: string[] = [];
  const detector = new DetectorEngine({
    clock,
    start: () => {
      const thread = new ThreadFake(script, SPANS);
      threads.push(thread);
      return thread;
    },
    log: { info: message => logged.push(message), warn: message => logged.push(message) },
  });
  return { detector, threads, logged };
}

const SECOND = new Float32Array(16_000).fill(0.25);
/** Lets the background load (a few microtasks on the fakes) land. */
const settle = async (): Promise<void> => {
  await Bun.sleep(5);
};

/** A detect that never answers until the returned function is called (a channel that is alive but stuck). */
const stuck = (script: Script): (() => void) => {
  let release: () => void = () => undefined;
  script.detectGate = new Promise<void>(resolve => (release = resolve));
  return release;
};

describe('the detector engine: a stuck channel', () => {
  test('a detect that never answers is given up on at the deadline: it answers undefined, so the caller detects itself', async () => {
    const script: Script = {};
    const clock = new TimerClock();
    const test = detectorRig(script, clock);
    await test.detector.warm(() => FILES);
    stuck(script);
    const pending = test.detector.detect(SECOND, () => FILES);
    await settle();
    clock.elapse();
    expect(await pending).toBeUndefined();
    // About a second, never more: a pause check cannot wait longer than that for a channel that is not answering.
    expect(clock.waits.at(-1)).toBeLessThanOrEqual(1_000);
    expect(test.logged).toContain('voice.detector.call_failed');
  });

  test('three hangs in a row drop the detector like three refusals; it is never called again', async () => {
    const script: Script = {};
    const clock = new TimerClock();
    const test = detectorRig(script, clock);
    await test.detector.warm(() => FILES);
    for (let call = 0; call < 3; call += 1) {
      stuck(script);
      const pending = test.detector.detect(SECOND, () => FILES);
      await settle();
      clock.elapse();
      expect(await pending).toBeUndefined();
    }
    expect(test.logged).toContain('voice.detector.given_up');
    expect(test.threads[0]?.terminated).toBe(true);
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    expect(test.threads).toHaveLength(1);
    expect(test.threads[0]?.kinds.filter(kind => kind === 'detect')).toHaveLength(3);
  });

  test('a late answer after the deadline is ignored: it neither throws nor wipes the strikes', async () => {
    const script: Script = {};
    const clock = new TimerClock();
    const test = detectorRig(script, clock);
    await test.detector.warm(() => FILES);
    const late = stuck(script);
    const first = test.detector.detect(SECOND, () => FILES);
    await settle();
    clock.elapse();
    expect(await first).toBeUndefined();
    late();
    await settle();
    // Two more hangs: with the late answer ignored these are strikes two and three, so the thread is given up.
    for (let call = 0; call < 2; call += 1) {
      stuck(script);
      const pending = test.detector.detect(SECOND, () => FILES);
      await settle();
      clock.elapse();
      expect(await pending).toBeUndefined();
    }
    expect(test.logged).toContain('voice.detector.given_up');
  });

  test('an answer inside the deadline is served, and its timer is let go', async () => {
    const clock = new TimerClock();
    const test = detectorRig({}, clock);
    await test.detector.warm(() => FILES);
    expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
    clock.elapse();
    expect(test.logged).not.toContain('voice.detector.call_failed');
  });
});

describe('the detector engine', () => {
  test('loads Silero alone on a thread of its own, answers its spans, and keeps the one thread for the next call', async () => {
    const test = detectorRig();
    await test.detector.warm(() => FILES);
    expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
    expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
    expect(test.threads).toHaveLength(1);
    expect(test.threads[0]?.requests[0]).toMatchObject({ kind: 'load', engine: 'vad', files: FILES });
    expect(test.threads[0]?.kinds).toEqual(['load', 'detect', 'detect']);
  });

  test('a check never waits for the load: while it is pending the caller answers, and once it lands the detector serves', async () => {
    let land: () => void = () => undefined;
    const test = detectorRig({ loadGate: new Promise<void>(resolve => (land = resolve)) });
    // The load is held: a check that waited for it would never answer here.
    const first = await Promise.race([
      test.detector.detect(SECOND, () => FILES),
      Bun.sleep(500).then(() => 'blocked' as const),
    ]);
    expect(first).toBeUndefined();
    // A second check while it is still loading starts no second thread and still answers at once.
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    expect(test.threads).toHaveLength(1);
    land();
    await settle();
    expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
    expect(test.threads).toHaveLength(1);
  });

  test('a channel that ended mid-turn: the next check answers at once and the thread is loaded again beside it', async () => {
    const test = detectorRig();
    await test.detector.warm(() => FILES);
    test.threads[0]?.end('it stopped');
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    await settle();
    expect(test.threads).toHaveLength(2);
    expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
  });

  test('the caller keeps its audio: the thread is sent a copy', async () => {
    const test = detectorRig();
    await test.detector.warm(() => FILES);
    await test.detector.detect(SECOND, () => FILES);
    expect(SECOND.byteLength).toBe(64_000);
    expect(SECOND[0]).toBe(0.25);
  });

  test('a thread that will not load answers nothing, said once, and is not tried again until a restart', async () => {
    const test = detectorRig({ loadFails: true });
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    await test.detector.warm(() => FILES);
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    expect(test.threads).toHaveLength(1);
    expect(test.threads[0]?.terminated).toBe(true);
    expect(test.logged.filter(line => line === 'voice.detector.load_error')).toHaveLength(1);
  });

  test('a call the thread refuses answers nothing, and three in a row give the thread up', async () => {
    const test = detectorRig({ detectFails: true });
    await test.detector.warm(() => FILES);
    for (let call = 0; call < 3; call += 1) expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    expect(test.logged).toContain('voice.detector.call_failed');
    expect(test.logged).toContain('voice.detector.given_up');
    expect(test.threads[0]?.terminated).toBe(true);
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    expect(test.threads).toHaveLength(1);
  });

  test('a host that stops between answered calls is started again every time', async () => {
    const test = detectorRig();
    for (let stops = 1; stops <= 5; stops += 1) {
      await test.detector.warm(() => FILES);
      expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
      test.threads.at(-1)?.end(`it stopped ${String(stops)}`);
    }
    expect(test.threads).toHaveLength(5);
    expect(test.logged).not.toContain('voice.detector.given_up');
  });

  test('a host that stops three times in a row without answering is given up: the engine’s thread detects', async () => {
    const test = detectorRig({ stopOnDetect: true });
    for (let stops = 1; stops <= 3; stops += 1) {
      await test.detector.warm(() => FILES);
      expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    }
    expect(test.threads).toHaveLength(3);
    expect(test.logged).toContain('voice.detector.stopped');
    expect(test.logged).toContain('voice.detector.given_up');
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    expect(test.threads).toHaveLength(3);
  });

  test('an unload lets go of the handles, ends the thread, and a later call loads a new one', async () => {
    const test = detectorRig();
    await test.detector.warm(() => FILES);
    await test.detector.detect(SECOND, () => FILES);
    await test.detector.unload();
    expect(test.threads[0]?.kinds).toContain('release');
    expect(test.threads[0]?.terminated).toBe(true);
    await test.detector.warm(() => FILES);
    expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
    expect(test.threads).toHaveLength(2);
  });

  test('an unload whose release is refused still ends the thread, and a later call loads a new one', async () => {
    const test = detectorRig({ releaseFails: true });
    await test.detector.warm(() => FILES);
    await test.detector.detect(SECOND, () => FILES);
    await test.detector.unload();
    expect(test.threads[0]?.kinds).toContain('release');
    expect(test.threads[0]?.terminated).toBe(true);
    await test.detector.warm(() => FILES);
    expect(test.threads).toHaveLength(2);
  });

  test('an unload while it loads ends that thread and the call is answered by the caller instead', async () => {
    const test = detectorRig();
    expect(await test.detector.detect(SECOND, () => FILES)).toBeUndefined();
    await test.detector.unload();
    await settle();
    expect(test.threads[0]?.terminated).toBe(true);
  });

  test('an unload while a check is in flight is the engine going idle, not a strike toward giving the thread up', async () => {
    const script: Script = {};
    const test = detectorRig(script);
    for (let cycle = 0; cycle < 4; cycle += 1) {
      await test.detector.warm(() => FILES);
      let release: () => void = () => undefined;
      script.detectGate = new Promise<void>(resolve => (release = resolve));
      const inFlight = test.detector.detect(SECOND, () => FILES);
      await settle();
      await test.detector.unload();
      release();
      expect(await inFlight).toBeUndefined();
    }
    expect(test.logged).not.toContain('voice.detector.call_failed');
    expect(test.logged).not.toContain('voice.detector.given_up');
    script.detectGate = undefined;
    await test.detector.warm(() => FILES);
    expect(await test.detector.detect(SECOND, () => FILES)).toEqual(SPANS);
  });
});

/** A speech engine on the native build whose files are all held, with a detector thread of its own beside the engine's thread. */
function engineRig(
  options: {
    script?: Script;
    detectorScript?: Script;
    detector?: boolean;
    detectorClock?: Pick<TimerClock, 'after'>;
    keywords?: { leaveWithHearing(): Promise<void> };
  } = {},
) {
  const files = new Files();
  for (const file of [...CATALOG, ...TARGET.files]) files.held.set(file.role, bytesOf(TEXTS.get(file.role) ?? ''));
  const engineThreads: ThreadFake[] = [];
  const detectorThreads: ThreadFake[] = [];
  const logged: string[] = [];
  const log = { info: (message: string) => logged.push(message), warn: (message: string) => logged.push(message) };
  const detector = new DetectorEngine({
    clock: options.detectorClock ?? { after: () => () => undefined },
    start: () => {
      const thread = new ThreadFake(options.detectorScript ?? {}, SPANS);
      detectorThreads.push(thread);
      return thread;
    },
    log,
  });
  const engine = new SpeechEngine({
    http: { request: async () => new Response('no', { status: 404 }) },
    files,
    machine: () => 'Studio Mac',
    clock: { after: () => () => undefined },
    start: () => {
      const thread = new ThreadFake(options.script ?? {}, OWN_SPANS);
      engineThreads.push(thread);
      return thread;
    },
    log,
    catalog: CATALOG,
    native: NATIVE,
    ...(options.detector === false ? {} : { detector }),
    ...(options.keywords === undefined ? {} : { keywords: options.keywords as never }),
  });
  return { engine, engineThreads, detectorThreads, logged };
}

describe('the speech engine on the native build', () => {
  test('the first pause check is answered by the engine’s own thread while the detector loads; after that the detector serves it', async () => {
    const test = engineRig();
    expect(await test.engine.detectSpeech(SECOND)).toEqual(OWN_SPANS);
    await settle();
    expect(await test.engine.detectSpeech(SECOND)).toEqual(SPANS);
    expect(test.detectorThreads).toHaveLength(1);
    expect(test.detectorThreads[0]?.kinds).toEqual(['load', 'detect']);
    expect(test.detectorThreads[0]?.requests[0]).toMatchObject({
      engine: 'vad',
      files: {
        'ort-wasm': { path: '/state/voice/models/test/ort-wasm' },
        vad: { path: '/state/voice/models/test/vad' },
      },
    });
    expect(test.engineThreads[0]?.kinds.filter(kind => kind === 'detect')).toHaveLength(1);
  });

  test('a pause check never waits for the detector’s load: with it held, the engine’s thread answers at once', async () => {
    let land: () => void = () => undefined;
    const test = engineRig({ detectorScript: { loadGate: new Promise<void>(resolve => (land = resolve)) } });
    const heard = await Promise.race([test.engine.detectSpeech(SECOND), Bun.sleep(500).then(() => 'blocked' as const)]);
    expect(heard).toEqual(OWN_SPANS);
    land();
    await settle();
    expect(await test.engine.detectSpeech(SECOND)).toEqual(SPANS);
  });

  test('a pause check is answered while a long decode is still in flight on the engine’s thread', async () => {
    let finish: () => void = () => undefined;
    const test = engineRig({ script: { decodeGate: new Promise<void>(resolve => (finish = resolve)) } });
    await test.engine.detectSpeech(SECOND);
    await settle();
    const decoding = test.engine.transcribe(SECOND);
    await Bun.sleep(5);
    expect(test.engineThreads[0]?.kinds).toContain('transcribe');
    // The decode is held: a check that queued behind it would never answer here.
    const heard = await Promise.race([test.engine.detectSpeech(SECOND), Bun.sleep(500).then(() => 'blocked' as const)]);
    expect(heard).toEqual(SPANS);
    finish();
    expect((await decoding).text).toBe('hello');
  });

  test('a detector thread that will not load: the engine’s own thread detects, as it did before, and says why', async () => {
    const test = engineRig({ detectorScript: { loadFails: true } });
    expect(await test.engine.detectSpeech(SECOND)).toEqual(OWN_SPANS);
    await settle();
    expect(test.logged).toContain('voice.detector.load_error');
    expect(test.engineThreads[0]?.kinds).toContain('detect');
  });

  test('a detector thread that faults mid-stream: that call and every one after are answered by the engine’s thread', async () => {
    const test = engineRig({ detectorScript: { detectFails: true } });
    for (let call = 0; call < 5; call += 1) {
      expect(await test.engine.detectSpeech(SECOND)).toEqual(OWN_SPANS);
      await settle();
    }
    expect(test.logged).toContain('voice.detector.given_up');
    expect(test.engineThreads[0]?.kinds.filter(kind => kind === 'detect')).toHaveLength(5);
  });

  test('a detector channel that is alive but stuck cannot stall a pause check: the engine’s thread answers at the deadline, and three hangs drop it', async () => {
    const clock = new TimerClock();
    const detectorScript: Script = {};
    const test = engineRig({ detectorScript, detectorClock: clock });
    await test.engine.detectSpeech(SECOND);
    await settle();
    for (let call = 0; call < 3; call += 1) {
      stuck(detectorScript);
      const pending = test.engine.detectSpeech(SECOND);
      await settle();
      clock.elapse();
      expect(await pending).toEqual(OWN_SPANS);
    }
    expect(test.logged).toContain('voice.detector.given_up');
    expect(await test.engine.detectSpeech(SECOND)).toEqual(OWN_SPANS);
    expect(test.detectorThreads[0]?.kinds.filter(kind => kind === 'detect')).toHaveLength(3);
  });

  test('an engine without a detector detects on its own thread', async () => {
    const test = engineRig({ detector: false });
    expect(await test.engine.detectSpeech(SECOND)).toEqual(OWN_SPANS);
    expect(test.detectorThreads).toHaveLength(0);
  });

  test('the next load waits until the stop words have left as well: they would hold the host, and with it the room', async () => {
    let gone: () => void = () => undefined;
    const test = engineRig({
      keywords: { leaveWithHearing: async () => await new Promise<void>(resolve => (gone = resolve)) },
    });
    await test.engine.transcribe(SECOND);
    const left = test.engine.unload('pick');
    const next = test.engine.transcribe(SECOND);
    await settle();
    expect(test.engineThreads).toHaveLength(1);
    gone();
    await left;
    await next;
    expect(test.engineThreads).toHaveLength(2);
  });

  test('unloading the engine ends the detector thread with it', async () => {
    const test = engineRig();
    await test.engine.detectSpeech(SECOND);
    await settle();
    await test.engine.unload();
    expect(test.detectorThreads[0]?.terminated).toBe(true);
    expect(test.engineThreads[0]?.terminated).toBe(true);
  });
});
