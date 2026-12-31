/**
 * A TINYASR PACK ON THIS DEVICE — the on-device voice (`on-device-voice.ts`) for one TinyASR catalog entry
 * (`tiny-models.ts`): its install is the shared WebAssembly program's bundle plus the pack's own (`bundle-set.ts`) and ends
 * with a test (the model loads and listens to a second of quiet), it runs in its own worker (`tiny-engine.ts`), and it
 * dictates a whole take at a time — record, then decode once on Stop — through the same session Parakeet 110M uses.
 *
 * The take's LANGUAGE is asked of the page when the take is decoded (`language`), never fixed when the voice is made.
 */

import { browserFetch, trustedWorkerUrl } from '../../shell-voice.ts';
import { BrowserRecognitionError, browserRecognitionErrorFrom } from './browser-recognition.ts';
import { runtimeAndModelInstaller, TestedInstaller, type TestPassMark } from './bundle-set.ts';
import { modelBundle, runtimeBundle } from './model-catalog.ts';
import type { ModelCacheStorage, ModelStorageManager } from './model-store.ts';
import { browserSessionHost, type OnDeviceHostGlobalLike, readOnDeviceSupport } from './on-device-host.ts';
import { OnDeviceVoice } from './on-device-voice.ts';
import { ParakeetRecognitionSession } from './parakeet-session.ts';
import { TinyEngine, TinyEngineError, type TinyWorkerLike } from './tiny-engine.ts';
import { TINYASR_RUNTIME, type TinyCatalogModel } from './tiny-models.ts';
import { languageProblem } from './tiny-worker-core.ts';

/** Where the build put the TinyASR worker and its WebAssembly program(s) (bound in `speech-assets.ts`). */
export interface TinyAssets {
  readonly workerUrl: string;
  readonly runtimeUrl: string;
}

/** The slice of the page a TinyASR voice binds. */
export interface TinyGlobalLike extends OnDeviceHostGlobalLike {
  readonly caches?: ModelCacheStorage;
  readonly Worker?: new (url: string, options: { type: 'module'; name: string }) => TinyWorkerLike;
  readonly navigator?: OnDeviceHostGlobalLike['navigator'] & { readonly storage?: ModelStorageManager };
}

/** Engine failures → the dictation panel's vocabulary. */
export const tinyFailure = (error: unknown): BrowserRecognitionError => {
  if (error instanceof TinyEngineError) {
    if (error.code === 'cancelled') return new BrowserRecognitionError('aborted', error.message);
    if (error.code === 'not-installed') return new BrowserRecognitionError('model-not-installed', error.message);
    return new BrowserRecognitionError('recognition-failed', error.message);
  }
  return browserRecognitionErrorFrom(error);
};

/** The mark that this pack's install test passed, kept in a cache of its own beside the model's. */
function passMark(caches: ModelCacheStorage | null, id: string): TestPassMark | undefined {
  if (caches === null) return undefined;
  const name = `fy:voice:${id}:tested`;
  const key = `/fy-stt/${id}/tested`;
  return {
    has: async () => (await (await caches.open(name)).match(key)) !== undefined,
    set: async () => (await caches.open(name)).put(key, new Response('passed')),
    clear: async () => {
      await caches.delete(name);
    },
  };
}

/**
 * The production voice for one TinyASR pack, bound to this page. `language` answers, at each take, the two-letter language
 * it is heard in; `sharedStillNeeded` answers, at Remove, whether another installed pack still needs the shared program.
 */
export function browserTinyVoice(
  model: TinyCatalogModel,
  global: TinyGlobalLike,
  assets: TinyAssets | null,
  language: () => string | null,
  sharedStillNeeded: () => boolean,
): OnDeviceVoice {
  const support = readOnDeviceSupport(global, assets !== null, model.shortName);
  const runtime = assets === null ? null : runtimeBundle(TINYASR_RUNTIME, assets.runtimeUrl);
  const Worker = global.Worker;
  if (!support.available || assets === null || runtime === null || Worker === undefined)
    return new OnDeviceVoice({ model, support, store: null, openSession: null });
  // The worker script is the app's own, built beside it; Trusted Types accepts exactly that URL.
  const engine = new TinyEngine(
    () => new Worker(trustedWorkerUrl(assets.workerUrl), { type: 'module', name: `fy-${model.id}` }),
    model.id,
    language,
  );
  const store = new TestedInstaller(
    runtimeAndModelInstaller(
      runtime,
      modelBundle(model),
      { caches: global.caches ?? null, fetch: browserFetch, storage: global.navigator?.storage ?? null },
      sharedStillNeeded,
    ),
    model.shortName,
    async signal => {
      // The worker is freed again whatever the test says (and a Cancel, Remove or the time limit ends it): the next take starts it when it is wanted.
      try {
        await engine.selfTest(signal);
      } finally {
        engine.unload();
      }
    },
    { mark: passMark(global.caches ?? null, model.id) },
  );
  const host = browserSessionHost(global);
  return new OnDeviceVoice({
    model,
    support,
    store,
    openSession: options => {
      // A take in a language this pack does not speak is refused BEFORE the microphone opens, so nobody speaks first and is then
      // refused. The worker keeps the same check as the last guard.
      const problem = languageProblem(model, language());
      if (problem !== null) throw new BrowserRecognitionError('recognition-unavailable', problem);
      return new ParakeetRecognitionSession(
        { ...host, engine, model: model.versionLabel, failure: tinyFailure },
        options,
      );
    },
    unload: () => engine.unload(),
  });
}
