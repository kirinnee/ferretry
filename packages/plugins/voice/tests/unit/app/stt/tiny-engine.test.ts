/**
 * Proves the page's side of the TinyASR worker: it spawns lazily and once and names its model first, hands every take the
 * language in use WHEN THE TAKE IS DECODED, transfers the samples, gives each answer to its own caller, turns a refused
 * language into an error that says so, honours abort, and gives a terminated or crashed worker's callers a clear answer.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import { TinyEngine, TinyEngineError, type TinyWorkerLike } from '../../../../app/lib/stt/tiny-engine.ts';
import type { TinyWorkerRequest } from '../../../../app/lib/stt/tiny-worker-core.ts';

class FakeWorker implements TinyWorkerLike {
  readonly posts: { message: TinyWorkerRequest; transfer: Transferable[] | undefined }[] = [];
  terminated = 0;
  readonly #message: ((event: { readonly data: unknown }) => void)[] = [];
  readonly #error: ((event: unknown) => void)[] = [];

  postMessage(message: TinyWorkerRequest, transfer?: Transferable[]): void {
    this.posts.push({ message, transfer });
  }
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: unknown) => void): void;
  addEventListener(type: string, listener: (event: never) => void): void {
    if (type === 'message') this.#message.push(listener as (event: { readonly data: unknown }) => void);
    else this.#error.push(listener as (event: unknown) => void);
  }
  terminate(): void {
    this.terminated += 1;
  }
  emit(data: unknown): void {
    for (const listener of this.#message) listener({ data });
  }
  crash(): void {
    for (const listener of this.#error) listener(new Event('error'));
  }
}

const setup = () => {
  const workers: FakeWorker[] = [];
  const language = { current: 'en' as string | null };
  const engine = new TinyEngine(
    () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    'tinyasr-en-ru-uk',
    () => language.current,
  );
  return { engine, workers, language, worker: () => workers.at(-1) as FakeWorker };
};

/** The language a post to the worker carried; a missing post reads as a sentence that fails the row. */
const languageIn = (post: { readonly message: unknown } | undefined): unknown =>
  post === undefined ? 'no post was made' : (post.message as { readonly language: unknown }).language;

const rejection = async (promise: Promise<unknown>): Promise<TinyEngineError> => {
  try {
    await promise;
  } catch (error) {
    return error as TinyEngineError;
  }
  throw new Error('it did not reject');
};

describe('TinyEngine', () => {
  it('spawns once on first use and names its model before anything else', () => {
    const { engine, workers, worker } = setup();
    should(workers).have.length(0);
    engine.preload();
    engine.preload();
    should(workers).have.length(1);
    should(worker().posts.map(post => post.message)).eql([{ type: 'load', model: 'tinyasr-en-ru-uk' }]);
  });

  it('sends a take with the language in use at that moment, and moves the samples', async () => {
    const { engine, worker, language } = setup();
    const first = new Float32Array(3);
    const answer = engine.transcribe(first);
    should(worker().posts[1]?.message).eql({ type: 'transcribe', id: 1, samples: first, language: 'en' });
    should(worker().posts[1]?.transfer).eql([first.buffer]);
    worker().emit({ type: 'result', id: 1, text: 'first take' });
    should(await answer).equal('first take');
    language.current = 'ru';
    const second = engine.transcribe(new Float32Array(1));
    should(languageIn(worker().posts[2])).equal('ru');
    language.current = null;
    void engine.transcribe(new Float32Array(1));
    should(languageIn(worker().posts[3])).equal(null);
    worker().emit({ type: 'result', id: 2, text: 'second take' });
    should(await second).equal('second take');
  });

  it('gives each answer to the take it belongs to, and an empty text as an empty text', async () => {
    const { engine, worker } = setup();
    const a = engine.transcribe(new Float32Array(1));
    const b = engine.transcribe(new Float32Array(1));
    worker().emit({ type: 'result', id: 2, text: 'for b' });
    worker().emit({ type: 'result', id: 1, text: '' });
    should(await a).equal('');
    should(await b).equal('for b');
  });

  it('turns a refused language into an error that keeps the worker’s sentence and code', async () => {
    const { engine, worker } = setup();
    const answer = engine.transcribe(new Float32Array(1));
    worker().emit({ type: 'failed', id: 1, code: 'language', message: 'This TinyASR pack hears en, ru, uk, not de.' });
    const error = await rejection(answer);
    should(error).be.instanceOf(TinyEngineError);
    should(error.code).equal('language');
    should(error.message).containEql('not de');
  });

  it('ignores a failure nobody is waiting for, and anything that is not a reply', () => {
    const { engine, worker } = setup();
    engine.preload();
    worker().emit({ type: 'failed', id: null, code: 'load-failed', message: 'x' });
    worker().emit({ type: 'failed', id: 99, code: 'load-failed', message: 'x' });
    worker().emit('nonsense');
    worker().emit(null);
    should(worker().terminated).equal(0);
  });

  it('reports the load time once, to the first take after a load', () => {
    const { engine, worker } = setup();
    engine.preload();
    should(engine.consumeLoadMs()).be.undefined();
    worker().emit({ type: 'ready', loadMs: 840 });
    should(engine.consumeLoadMs()).equal(840);
    should(engine.consumeLoadMs()).be.undefined();
  });

  it('answers an aborted take at once and sends nothing for one aborted before it began', async () => {
    const { engine, worker } = setup();
    const controller = new AbortController();
    const waiting = engine.transcribe(new Float32Array(1), controller.signal);
    controller.abort();
    const error = await rejection(waiting);
    should(error.code).equal('cancelled');
    const before = new AbortController();
    before.abort();
    should((await rejection(engine.transcribe(new Float32Array(1), before.signal))).code).equal('cancelled');
    should(worker().posts.filter(post => post.message.type === 'transcribe')).have.length(1);
  });

  it('runs the install’s self-test: it resolves when the worker passes it and rejects with the reason when not', async () => {
    const { engine, worker } = setup();
    const passed = engine.selfTest();
    should(worker().posts[1]?.message).eql({ type: 'self-test', id: 1 });
    worker().emit({ type: 'result', id: 1, text: '' });
    await passed;
    const failed = engine.selfTest();
    worker().emit({ type: 'failed', id: 2, code: 'transcribe-failed', message: 'the program trapped' });
    should((await rejection(failed)).message).equal('the program trapped');
  });

  it('ends the install’s self-test when its signal fires, though the worker never answers', async () => {
    const { engine } = setup();
    const stop = new AbortController();
    const running = rejection(engine.selfTest(stop.signal));
    stop.abort();
    should((await running).code).equal('cancelled');
  });

  it('gives every waiting take a clear answer when the worker script fails to start', async () => {
    const { engine, worker, workers } = setup();
    const answer = engine.transcribe(new Float32Array(1));
    worker().crash();
    const error = await rejection(answer);
    should(error.code).equal('worker-failed');
    should(worker().terminated).equal(1);
    engine.preload();
    should(workers).have.length(2);
  });

  it('terminates on unload, fails what was waiting, and starts a fresh worker for the next use', async () => {
    const { engine, worker, workers } = setup();
    const answer = engine.transcribe(new Float32Array(1));
    const old = worker();
    engine.unload();
    should(old.terminated).equal(1);
    should((await rejection(answer)).code).equal('cancelled');
    const next = engine.transcribe(new Float32Array(1));
    should(workers).have.length(2);
    // What the first worker says afterwards is nobody's.
    old.emit({ type: 'result', id: 2, text: 'late' });
    engine.unload();
    should((await rejection(next)).code).equal('cancelled');
  });
});
