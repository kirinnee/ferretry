/**
 * The page's side of the TinyASR worker (`app/worker/tiny-worker.ts`): start it, name its model, hand it a take and the
 * language it is spoken in, and stop it.
 *
 * One worker per model, started on first use — `preload()` starts the load the moment the microphone opens, so it
 * overlaps with the person speaking — and `unload()` terminates it, which gives the whole WebAssembly heap back at once.
 * It speaks the engine port `ParakeetRecognitionSession` drives (`preload`, `transcribe`, `consumeLoadMs`), plus the
 * self-test an install ends with.
 *
 * The LANGUAGE is read when a take is decoded, not when the engine is made: a person who changes it in Settings is heard
 * in the new one on the next take.
 */

import type { TinyWorkerFailure, TinyWorkerReply, TinyWorkerRequest } from './tiny-worker-core.ts';

/** The slice of `Worker` this module uses. */
export interface TinyWorkerLike {
  postMessage(message: TinyWorkerRequest, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  terminate(): void;
}

export class TinyEngineError extends Error {
  readonly code: TinyWorkerFailure | 'worker-failed' | 'cancelled';

  constructor(code: TinyEngineError['code'], message: string) {
    super(message);
    this.name = 'TinyEngineError';
    this.code = code;
  }
}

interface Pending {
  resolve(text: string): void;
  reject(error: TinyEngineError): void;
}

const REPLY_TYPES = new Set(['ready', 'result', 'failed']);

const isReply = (data: unknown): data is TinyWorkerReply =>
  typeof data === 'object' && data !== null && REPLY_TYPES.has((data as { type?: unknown }).type as string);

export class TinyEngine {
  readonly #spawn: () => TinyWorkerLike;
  readonly #model: string;
  readonly #language: () => string | null;
  #worker: TinyWorkerLike | null = null;
  readonly #pending = new Map<number, Pending>();
  #nextId = 1;
  #loadMs: number | undefined;

  /** `language` is the two-letter language the next take is heard in, or `null` when nobody knows it. */
  constructor(spawn: () => TinyWorkerLike, model: string, language: () => string | null) {
    this.#spawn = spawn;
    this.#model = model;
    this.#language = language;
  }

  /** Start loading the model now, so the first words do not wait for it. */
  preload(): void {
    this.#ensure();
  }

  /** How long the model took to load, once: the first take after a load reports it. */
  consumeLoadMs(): number | undefined {
    const loadMs = this.#loadMs;
    this.#loadMs = undefined;
    return loadMs;
  }

  /** Decode one whole take in the language now in use. An empty string is "heard nothing". */
  transcribe(samples: Float32Array, signal?: AbortSignal): Promise<string> {
    const language = this.#language();
    return this.#ask(id => ({ type: 'transcribe', id, samples, language }), signal, [samples.buffer]);
  }

  /** The install's last step: load the model and listen to one second of quiet. Rejects when it cannot. */
  async selfTest(signal?: AbortSignal): Promise<void> {
    await this.#ask(id => ({ type: 'self-test', id }), signal);
  }

  /** Stop the worker and free its memory. The next use starts a fresh one. */
  unload(): void {
    const worker = this.#worker;
    this.#worker = null;
    worker?.terminate();
    this.#failAll(new TinyEngineError('cancelled', 'The speech model was unloaded.'));
  }

  #ask(request: (id: number) => TinyWorkerRequest, signal?: AbortSignal, transfer?: Transferable[]): Promise<string> {
    const id = this.#nextId;
    this.#nextId += 1;
    const worker = this.#ensure();
    return new Promise<string>((resolve, reject) => {
      const onAbort = (): void => {
        this.#pending.delete(id);
        reject(new TinyEngineError('cancelled', 'Transcription was cancelled.'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#pending.set(id, {
        resolve: text => {
          signal?.removeEventListener('abort', onAbort);
          resolve(text);
        },
        reject: error => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      });
      worker.postMessage(request(id), transfer);
    });
  }

  #ensure(): TinyWorkerLike {
    if (this.#worker !== null) return this.#worker;
    const worker = this.#spawn();
    this.#worker = worker;
    worker.addEventListener('message', event => {
      if (this.#worker === worker) this.#receive(event.data);
    });
    worker.addEventListener('error', () => {
      if (this.#worker !== worker) return;
      // The worker script itself failed — refused by the page's policy, or a program that would not start. Nothing it was
      // asked will be answered, so every caller hears it now.
      this.#worker = null;
      worker.terminate();
      this.#failAll(
        new TinyEngineError('worker-failed', 'The on-device speech engine could not start in this browser.'),
      );
    });
    worker.postMessage({ type: 'load', model: this.#model });
    return worker;
  }

  #receive(data: unknown): void {
    if (!isReply(data)) return;
    if (data.type === 'ready') {
      this.#loadMs = data.loadMs;
      return;
    }
    if (data.type === 'result') {
      const pending = this.#pending.get(data.id);
      this.#pending.delete(data.id);
      pending?.resolve(data.text);
      return;
    }
    if (data.id === null) return;
    const pending = this.#pending.get(data.id);
    this.#pending.delete(data.id);
    pending?.reject(new TinyEngineError(data.code, data.message));
  }

  #failAll(error: TinyEngineError): void {
    const waiting = [...this.#pending.values()];
    this.#pending.clear();
    for (const pending of waiting) pending.reject(error);
  }
}
