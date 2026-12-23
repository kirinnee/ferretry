import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { fixedClock } from '@ferretry/kernel/testing';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { EnginePathsPort, ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES } from '../../../daemon/lib/engine/protocol.ts';
import { NATIVE_ADDON_ROLE, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { REPLY_ROLES, type ReplyFile } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * THE ENGINES OVER A NATIVE HOST THAT STOPS (docs/design/voice-modes.md §2.3.1). The host is a scripted thread: no process starts. What is
 * proved here is what the engines do with a host that stopped: the call that waited fails with a plain sentence, the engine says it stopped,
 * the next use starts a new host, and three stops in a row give the engine up for WebAssembly. That a REAL child's fault (SIGSEGV, a system
 * kill, a hang, a cut-short answer) reaches the client as these sentences is proved once each against a real process by
 * tests/integration/daemon/voice-host-client.test.ts, and what only a real process shows (fd 3, descriptors, an orphan) by
 * tests/integration/daemon/native-host-real.test.ts.
 */

/**
 * A native host's thread, scripted the way the fake host behaves: `SEGV` (or seven samples to transcribe) stops it with a crash, which it says
 * to its end listener and to the call that waited; once stopped it answers every call at once with that it stopped. Each `start` makes a new one.
 */
const hostThread = (
  words: string,
): {
  call: (request: { kind: string; text?: string; samples?: Float32Array }) => Promise<never>;
  terminate: () => Promise<void>;
  onEnd: (listener: (stopped: string | undefined) => void) => void;
} => {
  let ended = false;
  const listeners: ((stopped: string | undefined) => void)[] = [];
  const stop = (reason: string | undefined): void => {
    ended = true;
    for (const listener of listeners) listener(reason);
  };
  return {
    call: async request => {
      if (ended) throw new ChildStopped(`The ${words} stopped.`);
      if (request.kind === 'load') return { id: 1, ok: true, kind: 'load', loadMs: 5, memoryMb: 1 } as never;
      if (request.kind === 'transcribe') {
        if (request.samples?.length === 7) {
          stop('it crashed (SIGSEGV)');
          throw new ChildStopped(`The ${words} stopped: it crashed (SIGSEGV).`);
        }
        return {
          id: 1,
          ok: true,
          kind: 'transcribe',
          text: `heard ${request.samples?.length ?? 0}`,
          decodeMs: 1,
        } as never;
      }
      if (request.text?.includes('SEGV') === true) {
        stop('it crashed (SIGSEGV)');
        throw new ChildStopped(`The ${words} stopped: it crashed (SIGSEGV).`);
      }
      return { id: 1, ok: true, kind: 'speak', samples: new Float32Array(160).fill(0.25), speakMs: 2 } as never;
    },
    terminate: async () => {
      ended = true;
    },
    onEnd: listener => void listeners.push(listener),
  };
};

// ─── the reply engine over a native host that stops ──────────────────────────────────────────────────────────────────────────────

const body = (text: string) => new TextEncoder().encode(text);
const pin = (role: string): EngineFile => ({
  role,
  label: role,
  url: `https://example.test/${role}`,
  bytes: body(role).byteLength,
  sha256: createHash('sha256').update(body(role)).digest('hex'),
});
const TARGET: NativeTarget = {
  key: 'test-x64',
  files: [pin(NATIVE_ADDON_ROLE), pin('libsherpa-onnx-c-api.so'), pin('libonnxruntime.so')],
};
const CATALOG = REPLY_ROLES.map(role => pin(role)) as unknown as readonly ReplyFile[];
const NATIVE_MODEL = pin('model-fp32') as unknown as ReplyFile;

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>(
    [...TARGET.files, ...CATALOG, NATIVE_MODEL].map(file => [file.role, body(file.role)]),
  );
  pathOf = (file: { role: string }) => `/state/${file.role}`;
  freeBytes = async () => undefined;
  size = async (file: { role: string }) => this.held.get(file.role)?.byteLength;
  read = async (file: { role: string }) => this.held.get(file.role)?.slice();
  verify = async (wanted: readonly EngineFile[]) => verifyHeld(this.held, wanted);
  put = async (file: EngineFile, chunks: AsyncIterable<Uint8Array>) => await putHeld(this.held, file, chunks);
  write = async (file: { role: string }, bytes: Uint8Array) => void this.held.set(file.role, bytes);
  remove = async (file: { role: string }) => void this.held.delete(file.role);
}

/** A WebAssembly worker thread, scripted: it speaks, and says so. */
const wasmThread = (): ReplyThread => ({
  call: async request =>
    request.kind === 'load'
      ? ({ id: 1, ok: true, kind: 'load', loadMs: 1, memoryMb: 1 } as never)
      : ({ id: 1, ok: true, kind: 'speak', samples: new Float32Array(16).fill(0.5), speakMs: 1 } as never),
  terminate: async () => undefined,
  onEnd: () => undefined,
});

function engineOverHost() {
  const started: string[] = [];
  const logged: string[] = [];
  const engine = new ReplyVoiceEngine({
    http: { request: async () => new Response('no', { status: 404 }) },
    files: new Files(),
    machine: () => 'Studio Mac',
    clock: fixedClock(),
    start: kind => {
      started.push(kind);
      return kind === 'native' ? (hostThread('reply voice') as unknown as ReplyThread) : wasmThread();
    },
    log: { info: m => void logged.push(m), warn: m => void logged.push(m) },
    catalog: CATALOG,
    nativeModel: NATIVE_MODEL,
    native: { target: TARGET, threads: () => 4, platform: 'test-x64' },
  });
  return { engine, started, logged };
}

describe('the reply voice over a native host that crashes', () => {
  test('a crash mid-speak fails that line cleanly, says it stopped, and the next line starts a new host', async () => {
    const { engine, started } = engineOverHost();
    await engine.speak('hello there');
    expect((await engine.view()).runtime?.kind).toBe('native');

    // The fault: the host kills itself in the middle of speaking. Only this line fails.
    await expect(engine.speak('SEGV')).rejects.toThrow(/stopped: it crashed \(SIGSEGV\)/u);
    const stopped = await engine.view();
    expect(stopped.runtime?.kind).toBe('native');
    expect(stopped.runtime?.sentence).toMatch(/stopped on Studio Mac for a moment\. It starts again/u);
    expect(stopped.runtime?.sentence).not.toContain('SIGSEGV');
    expect(stopped.runtime?.detail).toContain('it crashed (SIGSEGV)');

    // The next use respawns: a new host, a new pid, the same engine; and it says it is running again.
    const again = await engine.speak('back again');
    expect(again.samples.length).toBe(160);
    expect(started).toEqual(['native', 'native']);
    expect((await engine.view()).runtime?.sentence).not.toMatch(/stopped on/u);
    await engine.unload();
  });

  test('three stops in a row give the native voice up for WebAssembly, with the reason said', async () => {
    const { engine, started } = engineOverHost();
    for (let attempt = 0; attempt < 3; attempt += 1) await expect(engine.speak('SEGV')).rejects.toThrow(/stopped/u);
    // The third stop was the last allowed: the voice that speaks next is the WebAssembly one.
    const spoken = await engine.speak('now on the slower voice');
    expect(spoken.samples.length).toBe(16);
    expect(started).toEqual(['native', 'native', 'native', 'wasm']);
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.sentence).not.toContain('SIGSEGV');
    // Given up: what runs now is the built-in engine, which did not stop.
    expect(view.runtime?.sentence).not.toContain('stopped');
    expect(view.runtime?.detail).not.toContain('built-in engine stopped');
    expect(view.runtime?.detail).toMatch(
      /could not start on Studio Mac \(it stopped 3 times in a row; the last time it crashed \(SIGSEGV\)\)/u,
    );
  });

  test('a stop that is followed by an answered call does not count toward the three', async () => {
    const { engine, started } = engineOverHost();
    for (let round = 0; round < 4; round += 1) {
      await expect(engine.speak('SEGV')).rejects.toThrow(/stopped/u);
      await engine.speak('it works again');
    }
    expect(started.every(kind => kind === 'native')).toBe(true);
    await engine.unload();
  });
});

// ─── the speech engine over a native host that stops ─────────────────────────────────────────────────────────────────────────────

const SPEECH_CATALOG = LOAD_ROLES.map(role => pin(role));

class SpeechFiles extends Files {
  constructor() {
    super();
    for (const file of [...SPEECH_CATALOG, ...TARGET.files]) this.held.set(file.role, body(file.role));
  }
}

const wasmSpeech = (): SpeechThread => ({
  call: async request =>
    request.kind === 'load'
      ? ({ id: 1, ok: true, kind: 'load', loadMs: 1, memoryMb: 1 } as never)
      : ({ id: 1, ok: true, kind: 'transcribe', text: 'wasm heard', decodeMs: 1 } as never),
  terminate: async () => undefined,
  onEnd: () => undefined,
});

function speechOverHost() {
  const started: string[] = [];
  const engine = new SpeechEngine({
    http: { request: async () => new Response('no', { status: 404 }) },
    files: new SpeechFiles(),
    machine: () => 'Studio Mac',
    clock: fixedClock(),
    start: kind => {
      started.push(kind);
      return kind === 'native' ? (hostThread('speech engine') as unknown as SpeechThread) : wasmSpeech();
    },
    log: { info: () => undefined, warn: () => undefined },
    catalog: SPEECH_CATALOG,
    native: { target: TARGET, threads: () => 4, platform: 'test-x64' },
  });
  return { engine, started };
}

describe('the speech engine over a native host that crashes', () => {
  test('a crash mid-decode fails that decode cleanly, says it stopped, and the next decode starts a new host', async () => {
    const { engine, started } = speechOverHost();
    expect((await engine.transcribe(new Float32Array(5))).text).toBe('heard 5');
    await expect(engine.transcribe(new Float32Array(7))).rejects.toThrow(/stopped: it crashed \(SIGSEGV\)/u);
    expect((await engine.view()).runtime?.sentence).toMatch(/stopped on Studio Mac for a moment\. It starts again/u);
    expect((await engine.transcribe(new Float32Array(5))).text).toBe('heard 5');
    expect((await engine.view()).runtime?.sentence).not.toMatch(/stopped on/u);
    expect(started).toEqual(['native', 'native']);
    await engine.unload();
  });

  test('three stops in a row give the native engine up for WebAssembly, with the reason said', async () => {
    const { engine, started } = speechOverHost();
    for (let attempt = 0; attempt < 3; attempt += 1)
      await expect(engine.transcribe(new Float32Array(7))).rejects.toThrow(/stopped/u);
    expect((await engine.transcribe(new Float32Array(5))).text).toBe('wasm heard');
    expect(started).toEqual(['native', 'native', 'native', 'wasm']);
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.sentence).not.toContain('SIGSEGV');
    // Given up: what runs now is the built-in engine, which did not stop.
    expect(view.runtime?.sentence).not.toContain('stopped');
    expect(view.runtime?.detail).not.toContain('built-in engine stopped');
    expect(view.runtime?.detail).toMatch(/it stopped 3 times in a row; the last time it crashed \(SIGSEGV\)/u);
    await engine.remove();
    expect((await engine.view()).runtime).toBeUndefined();
  });
});
