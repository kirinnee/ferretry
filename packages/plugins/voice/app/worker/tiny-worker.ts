/**
 * THE TINYASR WORKER — the composition root of on-device dictation with a TinyASR pack, built by Vite to
 * `/assets/tiny-worker-<hash>.js` (`speech-assets.ts` names it). One runs per pack in use.
 *
 * Wiring only, like `sherpa-worker.ts`: what the worker does with each message is decided in `lib/stt/tiny-worker-core.ts`,
 * where its bytes come from in `lib/stt/model-store.ts`, and what the program does in `lib/stt/tiny-asr.ts`. This file binds
 * that program to the core's runtime port, and is outside both coverage ledgers because it runs only inside a browser worker.
 *
 * NO NETWORK, NO CDN. The worker never downloads. The WebAssembly program is made from verified BYTES read from this device's
 * install, and the model's files are unpacked (they are stored gzipped, as the maker publishes them) from the same install,
 * re-hashed on the way out. Single-threaded: the app sends no cross-origin isolation headers.
 */

import { modelBundle, runtimeBundle } from '../lib/stt/model-catalog.ts';
import { type ModelCacheStorage, PinnedModelStore } from '../lib/stt/model-store.ts';
import { TinyAsr } from '../lib/stt/tiny-asr.ts';
import { tinyRuntimeFor } from '../lib/stt/tiny-models.ts';
import { supportsRelaxedSimd, TinyWorkerCore, type TinyWorkerReply } from '../lib/stt/tiny-worker-core.ts';

interface WorkerScope {
  readonly caches: ModelCacheStorage;
  readonly performance: { now(): number };
  postMessage(message: TinyWorkerReply): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
}

const scope = globalThis as unknown as WorkerScope;

/** The worker has no network path: a read that tried to fetch would be a bug, so it fails loudly. */
async function refuse(): Promise<Response> {
  throw new Error('the speech worker never downloads');
}

const storeOf = (bundle: NonNullable<ReturnType<typeof runtimeBundle>>): PinnedModelStore =>
  new PinnedModelStore({ bundle, caches: scope.caches, fetch: refuse });

/** A gzipped file's bytes, unpacked. */
const unpacked = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(
      new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer(),
  );

const core = new TinyWorkerCore({
  read: async (model, relaxedSimd) => {
    // The program's URL is irrelevant here: reading names files by role, never fetches.
    const program = runtimeBundle(tinyRuntimeFor(relaxedSimd), '');
    if (program === null) throw new Error('the TinyASR program has no bundle of its own');
    const runtime = (await storeOf(program).read()).get('runtime') ?? new Uint8Array();
    return { runtime, files: await storeOf(modelBundle(model)).read() };
  },
  runtime: {
    load: async (_model, runtime, files) => {
      const asr = files.get('asr');
      const vad = files.get('vad');
      if (asr === undefined || vad === undefined) throw new Error('the TinyASR files are not all installed');
      const tiny = await TinyAsr.start(runtime as BufferSource);
      tiny.load(await unpacked(asr), await unpacked(vad));
      return { transcribe: (samples, language) => tiny.whole(samples, language) };
    },
  },
  relaxedSimd: () => supportsRelaxedSimd(bytes => WebAssembly.validate(bytes as BufferSource)),
  post: reply => scope.postMessage(reply),
  now: () => scope.performance.now(),
});

scope.addEventListener('message', event => void core.handle(event.data));
