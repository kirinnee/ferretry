import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { ReplyVoiceViewSchema, VoiceEngineError, VoiceEngineViewSchema } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { EnginePathsPort, ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES, type SpeechCall } from '../../../daemon/lib/engine/protocol.ts';
import { NATIVE_ADDON_ROLE, type NativeParts, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { asUnavailable, NativeUnavailable } from '../../../daemon/lib/native/install.ts';
import { REPLY_ROLES, type ReplyFile } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import type { ReplyCall } from '../../../daemon/lib/reply/protocol.ts';
import manifest from '../../../manifest.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * THE PERSON'S CANCEL of a download that runs on the machine (B5-23 review, block 3), for the speech engine and the reply voice.
 * A server that goes quiet part way is the case that matters: the Cancel must end the wait, answer only when the install has really
 * stopped, delete what the install saved, and leave a working engine exactly as it was.
 */

const body = (text: string) => new TextEncoder().encode(text);
const pin = (role: string, text: string, host = 'huggingface.co'): EngineFile => ({
  role,
  label: role,
  url: `https://${host}/x/${role}/${createHash('sha256').update(text).digest('hex').slice(0, 8)}`,
  bytes: body(text).byteLength,
  sha256: createHash('sha256').update(body(text)).digest('hex'),
});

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

/** What the "server" does for one address: the whole file, or the first bytes and then silence until the end of time. */
type Serve = 'whole' | 'goes-quiet';

/** A download that sends its first bytes and then never answers again: only a Cancel can end the wait for it. */
const quiet = (text: string): Response => {
  const first = body(text).slice(0, 2);
  let sent = false;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(first);
          return undefined;
        }
        return new Promise<void>(() => undefined);
      },
    }),
  );
};

/** A fake network: each address is answered as `serve` says (default whole), and every address asked is kept. */
function network(texts: ReadonlyMap<string, string>, serve: (url: string) => Serve = () => 'whole') {
  const asked: string[] = [];
  return {
    asked,
    http: {
      request: async (url: string, init?: RequestInit) => {
        asked.push(url);
        const text = texts.get(url);
        if (text === undefined) return new Response('no', { status: 404 });
        void init;
        return serve(url) === 'whole' ? new Response(body(text)) : quiet(text);
      },
    },
  };
}

/** Lets the install begin saving: waits until the engine has counted a byte, or fails the test. */
async function untilDownloading(view: () => Promise<{ doneBytes: number }>): Promise<void> {
  for (let turn = 0; turn < 200; turn += 1) {
    if ((await view()).doneBytes > 0) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('the install never began downloading');
}

/** The answer, or the failure that it never came (a Cancel that hangs is the bug this guards). */
const within = async <T>(work: Promise<T>, ms = 2000): Promise<T> =>
  await Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the Cancel did not answer')), ms)),
  ]);

class SpeechThreadFake implements SpeechThread {
  terminated = false;
  async call(request: SpeechCall) {
    if (this.terminated) throw new Error('stopped');
    switch (request.kind) {
      case 'load':
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 1, memoryMb: 1 };
      case 'transcribe':
        return { id: 1, ok: true as const, kind: 'transcribe' as const, text: 'hello', decodeMs: 1 };
      case 'detect':
        return { id: 1, ok: true as const, kind: 'detect' as const, spans: [] };
      case 'probe':
        return { id: 1, ok: true as const, kind: 'probe' as const, version: '2.0.3' };
      case 'release':
        return { id: 1, ok: true as const, kind: 'release' as const };
    }
  }
  async terminate() {
    this.terminated = true;
  }
  onEnd() {}
}

class ReplyThreadFake implements ReplyThread {
  terminated = false;
  async call(request: ReplyCall) {
    if (this.terminated) throw new Error('stopped');
    switch (request.kind) {
      case 'load':
        return { id: 1, ok: true as const, kind: 'load' as const, loadMs: 1, memoryMb: 1 };
      case 'probe':
        return { id: 1, ok: true as const, kind: 'probe' as const, version: '2.0.3' };
      case 'release':
        return { id: 1, ok: true as const, kind: 'release' as const };
      case 'speak':
        return { id: 1, ok: true as const, kind: 'speak' as const, samples: new Float32Array(16_000), speakMs: 1 };
    }
  }
  async terminate() {
    this.terminated = true;
  }
  onEnd() {}
}

const log = { info: () => undefined, warn: () => undefined };
const clock = { after: () => () => undefined };

const SPEECH = LOAD_ROLES.map(role => pin(role, `speech ${role}`));
const REPLY = REPLY_ROLES.map(role => pin(role, `reply ${role}`) as ReplyFile);
const TARGET: NativeTarget = {
  key: 'test-x64',
  files: [
    pin(NATIVE_ADDON_ROLE, 'the addon', 'cdn.jsdelivr.net'),
    pin('libsherpa-onnx-c-api.so', 'the c api', 'cdn.jsdelivr.net'),
    pin('libonnxruntime.so', 'the runtime', 'cdn.jsdelivr.net'),
  ],
};
const native: NativeParts = { target: TARGET, threads: () => 2, platform: 'test-x64' };
const texts = (list: readonly EngineFile[], prefix: string): Map<string, string> =>
  new Map(list.map(file => [file.url, `${prefix} ${file.role}`]));
const roleOf = (url: string, list: readonly EngineFile[]): string | undefined =>
  list.find(file => file.url === url)?.role;

function speech(
  options: {
    serve?: (url: string) => Serve;
    withNative?: boolean;
    held?: readonly EngineFile[];
    afterInstall?: () => void;
  } = {},
) {
  const files = new Files();
  for (const file of options.held ?? []) files.held.set(file.role, body(`speech ${file.role}`));
  const served = texts([...SPEECH, ...TARGET.files], 'speech');
  for (const file of TARGET.files)
    served.set(
      file.url,
      file.role === NATIVE_ADDON_ROLE
        ? 'the addon'
        : file.role === 'libsherpa-onnx-c-api.so'
          ? 'the c api'
          : 'the runtime',
    );
  const net = network(served, options.serve);
  const engine = new SpeechEngine({
    http: net.http,
    files,
    machine: () => 'Studio Mac',
    clock,
    start: () => new SpeechThreadFake(),
    log,
    catalog: SPEECH,
    ...(options.withNative === true ? { native } : {}),
    ...(options.afterInstall === undefined ? {} : { afterInstall: options.afterInstall }),
  });
  return { engine, files, net };
}

function reply(options: { serve?: (url: string) => Serve; withNative?: boolean; held?: readonly EngineFile[] } = {}) {
  const files = new Files();
  for (const file of options.held ?? []) files.held.set(file.role, body(`reply ${file.role}`));
  const served = texts(REPLY, 'reply');
  for (const file of TARGET.files)
    served.set(
      file.url,
      file.role === NATIVE_ADDON_ROLE
        ? 'the addon'
        : file.role === 'libsherpa-onnx-c-api.so'
          ? 'the c api'
          : 'the runtime',
    );
  const net = network(served, options.serve);
  const engine = new ReplyVoiceEngine({
    http: net.http,
    files,
    machine: () => 'Studio Mac',
    clock,
    start: () => new ReplyThreadFake(),
    log,
    catalog: REPLY,
    ...(options.withNative === true ? { native, nativeModel: pin('model-fp32', 'reply fp32') as ReplyFile } : {}),
  });
  return { engine, files, net };
}

describe('the speech engine tells the speaker model to fetch once an Install has succeeded', () => {
  test('after a finished Install, once; never after a Cancel; and a hook that throws never fails the Install', async () => {
    let told = 0;
    const done = speech({
      afterInstall: () => {
        told += 1;
        throw new Error('the side fetch could not start');
      },
    });
    await done.engine.install();
    await done.engine.settled();
    expect(told).toBe(1);
    expect((await done.engine.view()).state).toBe('ready');
    const cancelled = speech({
      serve: () => 'goes-quiet',
      afterInstall: () => {
        told += 1;
      },
    });
    await cancelled.engine.install();
    await untilDownloading(() => cancelled.engine.view());
    await within(cancelled.engine.cancelInstall());
    expect(told).toBe(1);
  });
});

describe('Cancel: the speech engine', () => {
  test('ends a download the server went quiet on, answers only once it stopped, and leaves no file behind', async () => {
    const { engine, files } = speech({ serve: () => 'goes-quiet' });
    expect((await engine.install()).state).toBe('installing');
    await untilDownloading(() => engine.view());
    const view = await within(engine.cancelInstall());
    expect(VoiceEngineViewSchema.parse(view)).toMatchObject({
      state: 'failed',
      failure: { code: 'cancelled', sentence: expect.stringContaining('cancelled') },
    });
    expect(files.held.size).toBe(0);
    // The machine is free again: Try again starts a new install.
    expect((await engine.install()).state).toBe('installing');
    await within(engine.cancelInstall());
  });

  test('deletes the files this install had already finished saving, not only the one being written', async () => {
    const first = SPEECH.slice(0, 2).map(file => file.url);
    const { engine, files } = speech({ serve: url => (first.includes(url) ? 'whole' : 'goes-quiet') });
    await engine.install();
    for (let turn = 0; turn < 200 && files.held.size < 2; turn += 1)
      await new Promise(resolve => setTimeout(resolve, 5));
    expect(files.held.size).toBeGreaterThanOrEqual(2);
    const view = await within(engine.cancelInstall());
    expect(view.state).toBe('failed');
    expect(files.held.size).toBe(0);
  });

  test('keeps a working engine exactly as it was when an upgrade is cancelled, and says so', async () => {
    const served = (url: string): Serve => (roleOf(url, TARGET.files) === NATIVE_ADDON_ROLE ? 'whole' : 'goes-quiet');
    const { engine, files } = speech({ serve: served, withNative: true, held: SPEECH });
    expect((await engine.view()).state).toBe('ready');
    await engine.install();
    // The first addon file lands whole, the next one goes quiet.
    for (let turn = 0; turn < 200 && !files.held.has(NATIVE_ADDON_ROLE); turn += 1)
      await new Promise(resolve => setTimeout(resolve, 5));
    const view = await within(engine.cancelInstall());
    expect(view.state).toBe('ready');
    expect(view.runtime?.sentence).toContain('cancelled');
    for (const file of SPEECH) expect(files.held.has(file.role)).toBe(true);
    for (const file of TARGET.files) expect(files.held.has(file.role)).toBe(false);
  });

  test('with no install running it changes nothing', async () => {
    const { engine, files } = speech();
    expect((await engine.cancelInstall()).state).toBe('not_installed');
    expect(files.held.size).toBe(0);
  });
});

describe('Cancel: the reply voice', () => {
  test('ends a download the server went quiet on and leaves no file behind', async () => {
    const { engine, files } = reply({ serve: () => 'goes-quiet' });
    await engine.install();
    await untilDownloading(() => engine.view());
    const view = await within(engine.cancelInstall());
    expect(ReplyVoiceViewSchema.parse(view)).toMatchObject({ state: 'failed', failure: { code: 'cancelled' } });
    expect(files.held.size).toBe(0);
  });

  test('keeps a working voice when its upgrade is cancelled, and says so', async () => {
    const served = (url: string): Serve => (roleOf(url, TARGET.files) === NATIVE_ADDON_ROLE ? 'whole' : 'goes-quiet');
    const { engine, files } = reply({ serve: served, withNative: true, held: REPLY });
    expect((await engine.view()).state).toBe('ready');
    await engine.install();
    for (let turn = 0; turn < 200 && !files.held.has(NATIVE_ADDON_ROLE); turn += 1)
      await new Promise(resolve => setTimeout(resolve, 5));
    const view = await within(engine.cancelInstall());
    expect(view.state).toBe('ready');
    expect(view.runtime?.sentence).toContain('cancelled');
    for (const file of REPLY) expect(files.held.has(file.role)).toBe(true);
  });
});

describe('Cancel: the routes', () => {
  test('are a person’s voice.configure, never cached, one for the speech engine and one for the reply voice', () => {
    for (const path of ['/v1/voice/engine/cancel', '/v1/voice/reply-voice/cancel']) {
      const route = manifest.actions.routes.find(candidate => candidate.path === path);
      expect(route?.method).toBe('POST');
      expect(route?.capability).toMatchObject({ capability: 'voice', axis: 'configure' });
      expect(route?.caller).toBe('person');
      expect(route?.noStore).toBe(true);
    }
  });
});

describe('Cancel: a native step', () => {
  test('a cancel raised inside one is passed on as the cancel, never turned into "the library is unavailable"', () => {
    const cancelled = new VoiceEngineError('cancelled', 'Cancelled.');
    expect(() => asUnavailable(cancelled)).toThrow(cancelled);
    // Any other failure still says the native library could not run, so the install falls back to the WebAssembly engine.
    expect(() => asUnavailable(new Error('the addon would not load'))).toThrow(NativeUnavailable);
  });
});
