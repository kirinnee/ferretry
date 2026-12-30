/**
 * The TinyASR worker's behaviour, with the worker taken out: what it does with each message.
 *
 * `app/worker/tiny-worker.ts` is the composition root — it binds the WebAssembly program to {@link TinyRuntime} and the
 * worker's `postMessage` to `post`, and nothing else. Every decision is here, where a test drives it with a fake program:
 *
 *   - the model is loaded lazily, once, from the INSTALLED bytes the store verifies again on the way out — the worker has
 *     no network path and never downloads — and a failed load is not remembered;
 *   - one message at a time, in arrival order: the program has no concurrency contract;
 *   - a take is told its LANGUAGE. A language the loaded pack does not speak, or none at all, is refused with a sentence;
 *     it is never decoded as some other language and never answered with a silent empty text;
 *   - the SELF-TEST an install ends with: load the model and listen to one second of quiet. An engine that passes is
 *     installed; one that does not is removed, so a device that never chose never switches to it;
 *   - whether this browser can run the relaxed-SIMD build is decided here, by a pure probe.
 */

import { onDeviceModel } from './model-catalog.ts';
import type { TinyCatalogModel } from './tiny-models.ts';

/** 16 kHz mono, the only rate the program is fed. */
export const TINY_SAMPLE_RATE = 16_000;
/** One second of quiet: what the self-test listens to. */
export const SELF_TEST_SAMPLES = TINY_SAMPLE_RATE;

/**
 * A tiny module that only validates where the browser has relaxed SIMD (`i8x16.relaxed_swizzle` after two splats): the
 * probe the maker of the feature detection library publishes.
 */
export const RELAXED_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15,
  253, 128, 2, 11,
]);

/** Whether this browser can run the relaxed-SIMD build. `validate` is `WebAssembly.validate`; any failure reads as "no". */
export const supportsRelaxedSimd = (validate: (bytes: Uint8Array) => boolean): boolean => {
  try {
    return validate(RELAXED_SIMD_PROBE);
  } catch {
    return false;
  }
};

/** Messages the page sends the worker. */
export type TinyWorkerRequest =
  | { readonly type: 'load'; readonly model: string }
  | {
      readonly type: 'transcribe';
      readonly id: number;
      readonly samples: Float32Array;
      /** The two-letter language this take is heard in, or `null` when the page does not know it. */
      readonly language: string | null;
    }
  | { readonly type: 'self-test'; readonly id: number };

export type TinyWorkerFailure = 'not-installed' | 'integrity' | 'load-failed' | 'transcribe-failed' | 'language';

/** Messages the worker sends back. */
export type TinyWorkerReply =
  | { readonly type: 'ready'; readonly loadMs: number }
  | { readonly type: 'result'; readonly id: number; readonly text: string }
  | {
      readonly type: 'failed';
      /** The request that failed, or `null` for a `load` nobody is waiting on. */
      readonly id: number | null;
      readonly code: TinyWorkerFailure;
      readonly message: string;
    };

/** A loaded model. */
export interface TinyLoaded {
  /** Decode one whole take in a language the pack speaks. An empty string is "heard nothing". */
  transcribe(samples: Float32Array, language: string): string;
}

/** Turns the program's bytes and a model's verified files into a loaded model. */
export interface TinyRuntime {
  load(model: TinyCatalogModel, runtime: Uint8Array, files: ReadonlyMap<string, Uint8Array>): Promise<TinyLoaded>;
}

export interface TinyInstalledBytes {
  readonly runtime: Uint8Array;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface TinyWorkerCoreOptions {
  /** Reads and re-verifies the installed program and model; `relaxedSimd` says which program build to read. */
  read(model: TinyCatalogModel, relaxedSimd: boolean): Promise<TinyInstalledBytes>;
  readonly runtime: TinyRuntime;
  post(reply: TinyWorkerReply): void;
  /** Milliseconds on a monotonic clock, for the load time. */
  now(): number;
  /** Whether this browser can run the relaxed-SIMD build; plain by default. */
  readonly relaxedSimd?: () => boolean;
  /** The catalog entry for a model id; the shipped catalog by default, a suite's own otherwise. */
  readonly lookup?: (id: string) => TinyCatalogModel | null;
}

const catalogLookup = (id: string): TinyCatalogModel | null => {
  const model = onDeviceModel(id);
  return model?.runtime === 'tinyasr-wasm' ? model : null;
};

/** Parse a message from the page; anything else is ignored rather than trusted. */
export const parseTinyRequest = (data: unknown): TinyWorkerRequest | null => {
  if (typeof data !== 'object' || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.type === 'load') return typeof message.model === 'string' ? { type: 'load', model: message.model } : null;
  if (!Number.isSafeInteger(message.id)) return null;
  const id = message.id as number;
  if (message.type === 'self-test') return { type: 'self-test', id };
  if (message.type === 'transcribe' && message.samples instanceof Float32Array)
    return {
      type: 'transcribe',
      id,
      samples: message.samples,
      language: typeof message.language === 'string' ? message.language : null,
    };
  return null;
};

/** Why a take cannot be heard in `language` by this pack, as a sentence; `null` when it can. */
export const languageProblem = (model: TinyCatalogModel, language: string | null): string | null => {
  if (language === null)
    return 'TinyASR needs to be told the language you speak. Choose it in Settings › Voice, beside the engine.';
  if (!(model.pack.languages as readonly string[]).includes(language))
    return `This TinyASR pack hears ${model.pack.languages.join(', ')}, not ${language}. Choose a language it has in Settings › Voice, or install the pack for ${language}.`;
  return null;
};

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message.trim() !== '' ? error.message : fallback;

const codeOf = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

export class TinyWorkerCore {
  readonly #options: TinyWorkerCoreOptions;
  #model: TinyCatalogModel | null = null;
  #loaded: TinyLoaded | null = null;
  #tail: Promise<void> = Promise.resolve();

  constructor(options: TinyWorkerCoreOptions) {
    this.#options = options;
  }

  /** Queue one message. Resolves once it has been answered. */
  handle(data: unknown): Promise<void> {
    const request = parseTinyRequest(data);
    if (request === null) return Promise.resolve();
    const run = this.#tail.then(() => this.#run(request));
    this.#tail = run;
    return run;
  }

  async #run(request: TinyWorkerRequest): Promise<void> {
    const post = this.#options.post;
    if (request.type === 'load' && this.#model === null)
      this.#model = (this.#options.lookup ?? catalogLookup)(request.model);
    // A take in a language the pack lacks is refused before anything is loaded.
    if (request.type === 'transcribe' && this.#model !== null) {
      const problem = languageProblem(this.#model, request.language);
      if (problem !== null) {
        post({ type: 'failed', id: request.id, code: 'language', message: problem });
        return;
      }
    }
    const id = request.type === 'load' ? null : request.id;
    let loaded: TinyLoaded;
    try {
      loaded = await this.#load();
    } catch (error) {
      const code = codeOf(error);
      post({
        type: 'failed',
        id,
        code: code === 'not-installed' || code === 'integrity' ? code : 'load-failed',
        message: messageOf(error, 'The on-device speech model could not be loaded.'),
      });
      return;
    }
    if (request.type === 'load') return;
    const model = this.#model;
    try {
      if (request.type === 'self-test') {
        const language = model?.pack.languages[0] ?? 'en';
        loaded.transcribe(new Float32Array(SELF_TEST_SAMPLES), language);
        post({ type: 'result', id: request.id, text: '' });
        return;
      }
      post({ type: 'result', id: request.id, text: loaded.transcribe(request.samples, request.language ?? '').trim() });
    } catch (error) {
      post({
        type: 'failed',
        id: request.id,
        code: 'transcribe-failed',
        message: messageOf(error, 'The on-device speech model could not transcribe that.'),
      });
    }
  }

  async #load(): Promise<TinyLoaded> {
    if (this.#loaded !== null) return this.#loaded;
    const model = this.#model;
    if (model === null) throw new Error('No TinyASR model was named before the first request.');
    const startedAt = this.#options.now();
    const { runtime, files } = await this.#options.read(model, this.#options.relaxedSimd?.() ?? false);
    const loaded = await this.#options.runtime.load(model, runtime, files);
    this.#loaded = loaded;
    this.#options.post({ type: 'ready', loadMs: Math.max(0, this.#options.now() - startedAt) });
    return loaded;
  }
}
