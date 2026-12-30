/**
 * Proves a TinyASR pack's voice on this page: it refuses with the engine's own name where the page cannot run it, installs
 * the shared program and the pack as one download whose size adds up, keeps the program on Remove while another pack needs it,
 * starts its own worker only once a take is open, dictates through the whole-take session, and maps engine failures into the
 * dictation panel's vocabulary (a refused language reads as a failure with its sentence, not as silence).
 */

import { describe, it } from 'bun:test';
import should from 'should';
import {
  BrowserRecognitionError,
  type BrowserRecognitionSessionOptions,
} from '../../../../app/lib/stt/browser-recognition.ts';
import type { ModelCacheLike } from '../../../../app/lib/stt/model-store.ts';
import { ParakeetRecognitionSession } from '../../../../app/lib/stt/parakeet-session.ts';
import { TinyEngineError } from '../../../../app/lib/stt/tiny-engine.ts';
import { TINY_MODELS, TINYASR_RUNTIME, type TinyCatalogModel } from '../../../../app/lib/stt/tiny-models.ts';
import { browserTinyVoice, type TinyGlobalLike, tinyFailure } from '../../../../app/lib/stt/tiny-voice.ts';

const MODEL = TINY_MODELS[0] as TinyCatalogModel;
const ASSETS = { workerUrl: '/assets/tiny-worker-abc123.js', runtimeUrl: '/assets/tinyasr-abc123.wasm' };

const sessionOptions = (): BrowserRecognitionSessionOptions => ({
  onStart: () => undefined,
  onTranscript: () => undefined,
  onFailure: () => undefined,
  onAbort: () => undefined,
  onLimit: () => undefined,
});

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

class FakeWorker {
  static readonly made: { url: string; options: { type: 'module'; name: string }; worker: FakeWorker }[] = [];
  readonly posted: unknown[] = [];
  terminated = false;
  constructor(url: string, options: { type: 'module'; name: string }) {
    FakeWorker.made.push({ url, options, worker: this });
  }
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  addEventListener(): void {}
  terminate(): void {
    this.terminated = true;
  }
}

class FakeRecorder {
  readonly mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  start(): void {}
  stop(): void {
    this.onstop?.();
  }
  requestData(): void {
    this.ondataavailable?.({ data: new Blob([]) });
  }
}

/** Cache Storage as maps, recording which caches were opened and deleted. */
const cacheStorage = () => {
  const caches = new Map<string, Map<string, Response>>();
  const deleted: string[] = [];
  return {
    deleted,
    caches,
    storage: {
      open: async (name: string): Promise<ModelCacheLike> => {
        const cache = caches.get(name) ?? new Map<string, Response>();
        caches.set(name, cache);
        return {
          put: async (key, response) => void cache.set(key, response),
          match: async key => cache.get(key)?.clone(),
          delete: async key => cache.delete(key),
        };
      },
      delete: async (name: string) => {
        deleted.push(name);
        return caches.delete(name);
      },
    },
  };
};

const page = (overrides: Partial<TinyGlobalLike> = {}): TinyGlobalLike => ({
  isSecureContext: true,
  WebAssembly: {},
  Worker: FakeWorker as unknown as TinyGlobalLike['Worker'],
  caches: cacheStorage().storage,
  navigator: {
    mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [] }) },
    storage: { estimate: () => Promise.resolve({}) },
  },
  MediaRecorder: FakeRecorder as unknown as TinyGlobalLike['MediaRecorder'],
  OfflineAudioContext: class {} as unknown as TinyGlobalLike['OfflineAudioContext'],
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  ...overrides,
});

const english = (): string | null => 'en';

describe('browserTinyVoice', () => {
  it('is unsupported, with the engine’s name, where the page cannot run it or the build has no worker', () => {
    const refused = browserTinyVoice(MODEL, page({ isSecureContext: false }), ASSETS, english, () => false);
    should(refused.getSnapshot()).containEql({
      phase: 'unsupported',
      reason: 'TinyASR needs a secure HTTPS page in this browser.',
    });
    should(browserTinyVoice(MODEL, page(), null, english, () => false).getSnapshot().phase).equal('unsupported');
  });

  it('installs the shared program and the pack as one download whose size adds up', async () => {
    const caches = cacheStorage();
    const voice = browserTinyVoice(MODEL, page({ caches: caches.storage }), ASSETS, english, () => false);
    await voice.refresh();
    const snapshot = voice.getSnapshot();
    should(snapshot.phase).equal('absent');
    should(snapshot.totalBytes).equal(
      TINYASR_RUNTIME.file.bytes + MODEL.files.reduce((total, file) => total + file.bytes, 0),
    );
    should([...caches.caches.keys()].sort()).eql(['fy:voice:runtime-tinyasr', 'fy:voice:tinyasr-en-ru-uk']);
    await voice.remove();
    should(caches.deleted.sort()).eql(['fy:voice:runtime-tinyasr', 'fy:voice:tinyasr-en-ru-uk']);
  });

  it('keeps the shared program on Remove while another installed pack needs it', async () => {
    const caches = cacheStorage();
    const voice = browserTinyVoice(MODEL, page({ caches: caches.storage }), ASSETS, english, () => true);
    await voice.remove();
    should(caches.deleted).eql(['fy:voice:tinyasr-en-ru-uk']);
  });

  it('dictates through the whole-take session, starting its own worker only once a take is open', async () => {
    FakeWorker.made.length = 0;
    const voice = browserTinyVoice(MODEL, page(), ASSETS, english, () => false);
    const session = voice.createSession(sessionOptions());
    should(session).be.instanceOf(ParakeetRecognitionSession);
    should(FakeWorker.made).have.length(0);
    session.start();
    await flush();
    should(FakeWorker.made[0]?.url).equal(ASSETS.workerUrl);
    should(FakeWorker.made[0]?.options).eql({ type: 'module', name: 'fy-tinyasr-en-ru-uk' });
    should(FakeWorker.made[0]?.worker.posted[0]).eql({ type: 'load', model: 'tinyasr-en-ru-uk' });
    session.cancel();
    voice.unload();
    should(FakeWorker.made[0]?.worker.terminated).be.true();
  });
});

describe('tinyFailure', () => {
  it('maps a cancel to an abort and a missing install to "not installed"', () => {
    const cancelled = tinyFailure(new TinyEngineError('cancelled', 'Transcription was cancelled.'));
    should(cancelled).be.instanceOf(BrowserRecognitionError);
    should(cancelled.code).equal('aborted');
    should(tinyFailure(new TinyEngineError('not-installed', 'Install it first.')).code).equal('model-not-installed');
  });

  it('keeps the sentence of a refused language, a failed load and a crashed worker as a failure of the take', () => {
    for (const code of ['language', 'load-failed', 'transcribe-failed', 'worker-failed', 'integrity'] as const) {
      const error = tinyFailure(new TinyEngineError(code, `because ${code}`));
      should(error.code).equal('recognition-failed');
      should(error.message).equal(`because ${code}`);
    }
  });

  it('reads any other error the way the browser engines do', () => {
    should(tinyFailure(new Error('boom'))).be.instanceOf(BrowserRecognitionError);
  });
});
