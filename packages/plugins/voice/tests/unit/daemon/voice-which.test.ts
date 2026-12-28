import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { fixedClock } from '@ferretry/kernel/testing';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { EnginePathsPort } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES } from '../../../daemon/lib/engine/protocol.ts';
import { slowVoice } from '../../../daemon/lib/engine/voice-words.ts';
import { NATIVE_ADDON_ROLE, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { REPLY_ROLES, type ReplyFile } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * WHICH VOICE RUNS, SAID PLAINLY (the owner's fresh Ubuntu, 22 Dec): hearing and the reply voice each say "Fast voice." or
 * "Slow voice, because ..." with no library name; a native engine that stopped is a voice that needs attention, never "Not
 * installed"; the reason the native engine would not start survives a failed download of the built-in one; and the daemon's log says,
 * per hearing and per reply, which engine ran and for how many seconds (numbers and the engine's kind only, never a word).
 */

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
const REPLY_CATALOG = REPLY_ROLES.map(role => pin(role)) as unknown as readonly ReplyFile[];
const REPLY_FP32 = pin('model-fp32') as unknown as ReplyFile;
const SPEECH_CATALOG = LOAD_ROLES.map(role => pin(role));
/** What the native engines read besides the library: the speech engine's catalog without its WebAssembly runtime, the reply voice's shared files and fp32 model. */
const SPEECH_SHARED = SPEECH_CATALOG.filter(file => file.role !== 'sherpa-wasm');
const REPLY_SHARED = REPLY_CATALOG.filter(file => ['voices', 'tokens', 'lexicon'].includes(file.role));

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>();
  constructor(onDisk: readonly EngineFile[]) {
    for (const file of onDisk) this.held.set(file.role, body(file.role));
  }
  pathOf = (file: { role: string }) => `/state/${file.role}`;
  freeBytes = async () => undefined;
  size = async (file: { role: string }) => this.held.get(file.role)?.byteLength;
  verify = async (wanted: readonly EngineFile[]) => verifyHeld(this.held, wanted);
  put = async (file: EngineFile, chunks: AsyncIterable<Uint8Array>) => await putHeld(this.held, file, chunks);
  write = async (file: { role: string }, bytes: Uint8Array) => void this.held.set(file.role, bytes);
  remove = async (file: { role: string }) => void this.held.delete(file.role);
}

type Fields = Readonly<Record<string, string | number | boolean | null | undefined>>;
interface Line {
  readonly message: string;
  readonly fields: Fields;
}

/** A native host that decodes in 1.5 s and speaks in 0.4 s, and that a line of "SEGV" (or seven samples) stops. */
const nativeHost = (): { call: (request: never) => Promise<never>; terminate: () => Promise<void>; onEnd: never } => {
  let ended = false;
  const listeners: ((stopped: string | undefined) => void)[] = [];
  const stop = (): never => {
    ended = true;
    for (const listener of listeners) listener('it crashed (SIGSEGV)');
    throw new ChildStopped('The host stopped: it crashed (SIGSEGV).');
  };
  return {
    call: (async (request: { kind: string; text?: string; samples?: Float32Array }) => {
      if (ended) throw new ChildStopped('The host stopped.');
      if (request.kind === 'probe') return { id: 1, ok: true, kind: 'probe', version: '1' };
      if (request.kind === 'load') return { id: 1, ok: true, kind: 'load', loadMs: 5, memoryMb: 400 };
      if (request.kind === 'transcribe') {
        if (request.samples?.length === 7) return stop();
        return { id: 1, ok: true, kind: 'transcribe', text: 'secret words', decodeMs: 1500 };
      }
      if (request.text?.includes('SEGV') === true) return stop();
      return { id: 1, ok: true, kind: 'speak', samples: new Float32Array(8_000).fill(0.25), speakMs: 400 };
    }) as never,
    terminate: async () => {
      ended = true;
    },
    onEnd: ((listener: (stopped: string | undefined) => void) => void listeners.push(listener)) as never,
  };
};

const wasmHost = (): { call: (request: never) => Promise<never>; terminate: () => Promise<void>; onEnd: never } => ({
  call: (async (request: { kind: string }) => {
    if (request.kind === 'load') return { id: 1, ok: true, kind: 'load', loadMs: 9, memoryMb: 900 };
    if (request.kind === 'transcribe')
      return { id: 1, ok: true, kind: 'transcribe', text: 'secret words', decodeMs: 4000 };
    return { id: 1, ok: true, kind: 'speak', samples: new Float32Array(8_000).fill(0.25), speakMs: 2000 };
  }) as never,
  terminate: async () => undefined,
  onEnd: (() => undefined) as never,
});

interface Rig {
  readonly files: Files;
  /** The addresses the engine asked the network for. */
  readonly asked: string[];
  readonly lines: Line[];
}

function network(served: readonly EngineFile[], asked: string[]) {
  return {
    request: async (url: string) => {
      asked.push(url);
      const file = served.find(candidate => candidate.url === url);
      return file === undefined ? new Response('no', { status: 404 }) : new Response(body(file.role));
    },
  };
}

interface Make {
  readonly onDisk: readonly EngineFile[];
  /** What the network can hand over. */
  readonly served?: readonly EngineFile[];
  readonly target?: NativeTarget | undefined;
  /** The thread of an engine that is asked to probe or load natively, by what it is. */
  readonly start?: (kind: 'native' | 'wasm') => never;
}

function replyRig(make: Make) {
  const files = new Files(make.onDisk);
  const asked: string[] = [];
  const lines: Line[] = [];
  const engine = new ReplyVoiceEngine({
    http: network(make.served ?? [], asked),
    files,
    machine: () => 'Studio Mac',
    clock: fixedClock(),
    start: ((kind: 'native' | 'wasm') =>
      make.start?.(kind) ?? (kind === 'native' ? nativeHost() : wasmHost())) as never,
    log: {
      info: (message, fields = {}) => void lines.push({ message, fields }),
      warn: (message, fields = {}) => void lines.push({ message, fields }),
    },
    catalog: REPLY_CATALOG,
    nativeModel: REPLY_FP32,
    native: { target: 'target' in make ? make.target : TARGET, threads: () => 4, platform: 'test-x64' },
  });
  return { engine, files, asked, lines } satisfies Rig & { engine: ReplyVoiceEngine };
}

function speechRig(make: Make) {
  const files = new Files(make.onDisk);
  const asked: string[] = [];
  const lines: Line[] = [];
  const engine = new SpeechEngine({
    http: network(make.served ?? [], asked),
    files,
    machine: () => 'Studio Mac',
    clock: fixedClock(),
    start: ((kind: 'native' | 'wasm') =>
      make.start?.(kind) ?? (kind === 'native' ? nativeHost() : wasmHost())) as never,
    log: {
      info: (message, fields = {}) => void lines.push({ message, fields }),
      warn: (message, fields = {}) => void lines.push({ message, fields }),
    },
    catalog: SPEECH_CATALOG,
    native: { target: 'target' in make ? make.target : TARGET, threads: () => 4, platform: 'test-x64' },
  });
  return { engine, files, asked, lines } satisfies Rig & { engine: SpeechEngine };
}

/** Both engines, the same story: what is on disk when only the native engine is, only the built-in one is, or both. */
const NATIVE_ONLY = {
  speech: [...SPEECH_SHARED, ...TARGET.files],
  reply: [...REPLY_SHARED, REPLY_FP32, ...TARGET.files],
};
const WASM_ONLY = { speech: SPEECH_CATALOG, reply: REPLY_CATALOG };

const LIBRARY_NAMES = /sherpa|onnx|libEGL|libstdc|\.so\b|native engine|WebAssembly|Google|MediaPipe|Kokoro|Parakeet/iu;

describe('the line says Fast voice or Slow voice, because ...', () => {
  const fast = [
    ['the speech engine', async () => await speechRig({ onDisk: NATIVE_ONLY.speech }).engine.view()],
    ['the reply voice', async () => await replyRig({ onDisk: NATIVE_ONLY.reply }).engine.view()],
  ] as const;
  test.each(fast)('%s: the native engine is "Fast voice."', async (_name, view) => {
    const { runtime } = await view();
    expect(runtime?.kind).toBe('native');
    expect(runtime?.sentence).toBe('Fast voice.');
  });

  const slow = [
    ['the speech engine', (make: Make) => speechRig(make)],
    ['the reply voice', (make: Make) => replyRig(make)],
  ] as const;
  describe.each(slow)('%s', (name, rig) => {
    const key = name === 'the speech engine' ? 'speech' : 'reply';
    test('only the built-in engine installed, the fast one never tried: "Slow voice, because the fast voice is not installed yet" and a button to switch', async () => {
      const { runtime } = await rig({ onDisk: WASM_ONLY[key] }).engine.view();
      expect(runtime?.kind).toBe('wasm');
      expect(runtime?.sentence).toStartWith('Slow voice, because the fast voice is not installed yet.');
      expect(runtime?.sentence).not.toMatch(LIBRARY_NAMES);
      expect(runtime?.upgradeBytes).toBeGreaterThan(0);
    });

    test('the fast engine stopped three times in a row: "Slow voice, because the fast voice would not keep running", no button, the reason behind the (i)', async () => {
      const made = rig({ onDisk: [...WASM_ONLY[key], ...NATIVE_ONLY[key]] });
      const stop = async (): Promise<void> => {
        if ('transcribe' in made.engine)
          await expect(made.engine.transcribe(new Float32Array(7))).rejects.toThrow(/stopped/u);
        else await expect(made.engine.speak('SEGV')).rejects.toThrow(/stopped/u);
      };
      await stop();
      await stop();
      await stop();
      const { runtime } = await made.engine.view();
      expect(runtime?.kind).toBe('wasm');
      expect(runtime?.sentence).toStartWith('Slow voice, because the fast voice would not keep running');
      expect(runtime?.sentence).not.toMatch(LIBRARY_NAMES);
      expect(runtime?.sentence).not.toContain('SIGSEGV');
      expect(runtime?.upgradeBytes).toBeUndefined();
      expect(runtime?.detail).toContain('SIGSEGV');
    });

    test('this kind of machine has no fast engine: "Slow voice, because there is no fast voice for this kind of machine"', async () => {
      const { runtime } = await rig({ onDisk: WASM_ONLY[key], target: undefined }).engine.view();
      expect(runtime?.kind).toBe('wasm');
      expect(runtime?.sentence).toStartWith('Slow voice, because there is no fast voice for this kind of machine.');
      expect(runtime?.sentence).not.toMatch(LIBRARY_NAMES);
      expect(runtime?.upgradeBytes).toBeUndefined();
    });

    test('the fast engine would not start at Install (a library is missing): the slow voice says so, and the raw reason stays behind the (i)', async () => {
      const probeFails = (kind: 'native' | 'wasm'): never =>
        (kind === 'native'
          ? {
              call: async (request: { kind: string }) => {
                if (request.kind === 'probe') throw new Error('libstdc++.so.6: cannot open shared object file');
                return { id: 1, ok: true, kind: request.kind, loadMs: 1, memoryMb: 1, text: '', decodeMs: 1 };
              },
              terminate: async () => undefined,
              onEnd: () => undefined,
            }
          : wasmHost()) as never;
      const catalog = key === 'speech' ? SPEECH_CATALOG : REPLY_CATALOG;
      const made = rig({
        onDisk: [],
        served: [...TARGET.files, ...catalog, ...(key === 'speech' ? SPEECH_SHARED : [...REPLY_SHARED, REPLY_FP32])],
        start: probeFails,
      });
      await made.engine.install();
      await made.engine.settled?.();
      const { runtime } = await made.engine.view();
      expect(runtime?.kind).toBe('wasm');
      expect(runtime?.sentence).toStartWith('Slow voice, because the fast voice would not start on this machine.');
      expect(runtime?.sentence).not.toMatch(LIBRARY_NAMES);
      expect(runtime?.detail).toContain('libstdc++.so.6');
    });
  });
});

describe('the other reasons the slow voice gives', () => {
  test('the fast engine could not be installed (a download or a disk), which is not the same as not starting', () => {
    expect(slowVoice({ gaveUp: 'install', installable: false, nothingHere: false })).toBe(
      'Slow voice, because the fast voice could not be installed.',
    );
  });

  test('with no cause known, the slow voice still says so plainly', () => {
    expect(slowVoice({ gaveUp: undefined, installable: false, nothingHere: false })).toBe(
      'Slow voice, because the fast voice is not available on this machine.',
    );
  });
});

describe('a native engine that stopped is not "Not installed"', () => {
  const engines = [
    [
      'the speech engine',
      async () => {
        const made = speechRig({ onDisk: NATIVE_ONLY.speech });
        for (let n = 0; n < 3; n += 1) await expect(made.engine.transcribe(new Float32Array(7))).rejects.toThrow();
        return made.engine;
      },
    ],
    [
      'the reply voice',
      async () => {
        const made = replyRig({ onDisk: NATIVE_ONLY.reply });
        for (let n = 0; n < 3; n += 1) await expect(made.engine.speak('SEGV')).rejects.toThrow();
        return made.engine;
      },
    ],
  ] as const;
  test.each(engines)(
    '%s: given up after three stops with nothing else installed, it says why and offers Try again',
    async (_name, stopped) => {
      const view = await (await stopped()).view();
      expect(view.state).toBe('failed');
      expect(view.failure?.sentence).toContain('Try again');
      expect(view.failure?.sentence).not.toMatch(LIBRARY_NAMES);
      expect(view.failure?.sentence).not.toContain('SIGSEGV');
      expect(view.failure?.detail).toContain('SIGSEGV');
      expect(view.runtime).toBeUndefined();
    },
  );
});

describe('the reason the fast engine would not start survives a failed download of the built-in one', () => {
  const unavailable = (kind: 'native' | 'wasm'): never =>
    (kind === 'native'
      ? {
          call: async (request: { kind: string }) => {
            if (request.kind === 'probe') throw new Error('libstdc++.so.6: cannot open shared object file');
            throw new Error('unexpected');
          },
          terminate: async () => undefined,
          onEnd: () => undefined,
        }
      : wasmHost()) as never;

  test('the speech engine', async () => {
    // The network hands over the library, never the built-in engine's files.
    const made = speechRig({ onDisk: [], served: TARGET.files, start: unavailable });
    await made.engine.install();
    await made.engine.settled?.();
    const view = await made.engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.detail).toContain('libstdc++.so.6');
    expect(made.lines.some(line => line.message === 'voice.engine.native_unavailable')).toBe(true);
  });

  test('the reply voice', async () => {
    const made = replyRig({ onDisk: [], served: TARGET.files, start: unavailable });
    await made.engine.install();
    await made.engine.settled();
    const view = await made.engine.view();
    expect(view.state).toBe('failed');
    expect(view.failure?.detail).toContain('libstdc++.so.6');
    expect(made.lines.some(line => line.message === 'voice.reply.native_unavailable')).toBe(true);
  });
});

describe('the log says which engine ran and for how many seconds, and never a word', () => {
  const noWords = (lines: readonly Line[]): void => {
    for (const line of lines)
      for (const [name, value] of Object.entries(line.fields)) {
        if (typeof value === 'string') expect(['engine', 'reason', 'version', 'code', 'stream']).toContain(name);
        expect(String(value)).not.toContain('secret');
        expect(String(value)).not.toContain('hello there');
      }
  };

  test('one hearing: engine, decode seconds and the seconds of audio', async () => {
    const made = speechRig({ onDisk: NATIVE_ONLY.speech });
    const heard = await made.engine.transcribe(new Float32Array(32_000));
    expect(heard.text).toBe('secret words');
    const line = made.lines.find(entry => entry.message === 'voice.engine.heard');
    expect(line?.fields).toEqual({ engine: 'native', seconds: 1.5, audioSeconds: 2 });
    noWords(made.lines);
  });

  test('one turn is ONE line, not one per interim decode, and it is the built-in engine when that ran', async () => {
    const made = speechRig({ onDisk: WASM_ONLY.speech });
    const turn = await made.engine.openTurn();
    await turn.push(new Float32Array(16_000));
    await turn.push(new Float32Array(16_000));
    const heard = await turn.finish();
    expect(heard.text).toBe('secret words');
    const lines = made.lines.filter(entry => entry.message === 'voice.engine.heard');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.fields).toMatchObject({ engine: 'wasm', seconds: 4 });
    expect(typeof lines[0]?.fields.audioSeconds).toBe('number');
    noWords(made.lines);
  });

  test('a turn finished twice is logged once, and a turn that was given up is not logged at all', async () => {
    const made = speechRig({ onDisk: NATIVE_ONLY.speech });
    const turn = await made.engine.openTurn();
    await turn.push(new Float32Array(16_000));
    // The wrapper hands on what the turn decoded so far, as the turn itself would.
    expect(['undefined', 'object']).toContain(typeof turn.decoded);
    await turn.finish();
    await turn.finish();
    expect(made.lines.filter(entry => entry.message === 'voice.engine.heard')).toHaveLength(1);
    const dropped = await made.engine.openTurn();
    await dropped.push(new Float32Array(16_000));
    dropped.cancel();
    await dropped.finish().catch(() => undefined);
    expect(made.lines.filter(entry => entry.message === 'voice.engine.heard')).toHaveLength(1);
  });

  test('one reply piece: engine, seconds to speak and seconds of sound', async () => {
    const made = replyRig({ onDisk: NATIVE_ONLY.reply });
    await made.engine.speak('hello there');
    const line = made.lines.find(entry => entry.message === 'voice.reply.spoke');
    expect(line?.fields).toEqual({ engine: 'native', seconds: 0.4, audioSeconds: 0.5, speed: 1 });
    noWords(made.lines);
  });

  test('the install proof is not a reply: it logs ready, not spoke', async () => {
    const made = replyRig({ onDisk: [], served: [...TARGET.files, ...REPLY_SHARED, REPLY_FP32] });
    await made.engine.install();
    await made.engine.settled();
    expect(made.lines.filter(entry => entry.message === 'voice.reply.spoke')).toEqual([]);
  });
});
