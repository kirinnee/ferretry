/**
 * Proves what the TinyASR worker does with each message, with the worker and the WebAssembly program taken out: it loads the
 * model lazily and once, answers one message at a time, refuses a take whose language the pack lacks (or that has none) with a
 * sentence instead of decoding it as another language, answers an empty text as an empty text, ends an install with a
 * self-test, forgets a failed load, reads the relaxed-SIMD build only where the browser can run it, and ignores anything that is
 * not its own message.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import { TINY_MODELS, type TinyCatalogModel } from '../../../../app/lib/stt/tiny-models.ts';
import {
  languageProblem,
  parseTinyRequest,
  RELAXED_SIMD_PROBE,
  SELF_TEST_SAMPLES,
  supportsRelaxedSimd,
  type TinyLoaded,
  type TinyWorkerReply,
  TinyWorkerCore,
} from '../../../../app/lib/stt/tiny-worker-core.ts';

const MODEL = TINY_MODELS[0] as TinyCatalogModel;
const GERMAN = TINY_MODELS[2] as TinyCatalogModel;

interface Heard {
  samples: number;
  language: string;
}

const setup = (options: { text?: string; failLoads?: number; failTranscribe?: boolean; relaxed?: boolean } = {}) => {
  const replies: TinyWorkerReply[] = [];
  const heard: Heard[] = [];
  const reads: { model: string; relaxed: boolean }[] = [];
  let loads = 0;
  let failLoads = options.failLoads ?? 0;
  let clock = 100;
  const core = new TinyWorkerCore({
    read: (model, relaxed) => {
      reads.push({ model: model.id, relaxed });
      return Promise.resolve({ runtime: new Uint8Array([1]), files: new Map([['asr', new Uint8Array([2])]]) });
    },
    runtime: {
      load: (): Promise<TinyLoaded> => {
        loads += 1;
        if (failLoads > 0) {
          failLoads -= 1;
          return Promise.reject(new Error('no memory'));
        }
        return Promise.resolve({
          transcribe: (samples, language) => {
            heard.push({ samples: samples.length, language });
            if (options.failTranscribe === true) throw new Error('the program trapped');
            return options.text ?? '  hello there ';
          },
        });
      },
    },
    post: reply => replies.push(reply),
    now: () => {
      clock += 25;
      return clock;
    },
    relaxedSimd: () => options.relaxed === true,
    lookup: id => [MODEL, GERMAN].find(model => model.id === id) ?? null,
  });
  return { core, replies, heard, reads, loads: () => loads };
};

const take = (id: number, language: string | null, length = 4) => ({
  type: 'transcribe',
  id,
  samples: new Float32Array(length),
  language,
});

describe('TinyWorkerCore', () => {
  it('loads once, on the first message, and says how long it took', async () => {
    const { core, replies, loads } = setup();
    await core.handle({ type: 'load', model: MODEL.id });
    await core.handle(take(1, 'en'));
    await core.handle(take(2, 'en'));
    should(loads()).equal(1);
    should(replies[0]).eql({ type: 'ready', loadMs: 25 });
  });

  it('answers a take with its text trimmed, in the language it was given', async () => {
    const { core, replies, heard } = setup();
    await core.handle({ type: 'load', model: MODEL.id });
    await core.handle(take(7, 'ru', 6));
    should(replies.at(-1)).eql({ type: 'result', id: 7, text: 'hello there' });
    should(heard).eql([{ samples: 6, language: 'ru' }]);
  });

  it('answers a take nobody heard as an empty text, never as a failure', async () => {
    const { core, replies } = setup({ text: '' });
    await core.handle({ type: 'load', model: MODEL.id });
    await core.handle(take(3, 'en'));
    should(replies.at(-1)).eql({ type: 'result', id: 3, text: '' });
  });

  it('refuses a language the pack does not speak, and a take with none, before it decodes anything', async () => {
    const { core, replies, heard } = setup();
    await core.handle({ type: 'load', model: MODEL.id });
    await core.handle(take(4, 'de'));
    await core.handle(take(5, null));
    const failures = replies.filter(
      (reply): reply is Extract<TinyWorkerReply, { type: 'failed' }> => reply.type === 'failed',
    );
    should(failures.map(failure => [failure.id, failure.code])).eql([
      [4, 'language'],
      [5, 'language'],
    ]);
    should(failures[0]?.message).containEql('en, ru, uk');
    should(failures[1]?.message).containEql('Settings › Voice');
    should(heard).eql([]);
  });

  it('hears a language of ITS pack: German in the French-German pack', async () => {
    const { core, replies, heard } = setup();
    await core.handle({ type: 'load', model: GERMAN.id });
    await core.handle(take(1, 'de'));
    should(replies.at(-1)?.type).equal('result');
    should(heard.map(one => one.language)).eql(['de']);
  });

  it('turns the program failing into one failure for that take, and goes on', async () => {
    const { core, replies } = setup({ failTranscribe: true });
    await core.handle({ type: 'load', model: MODEL.id });
    await core.handle(take(8, 'en'));
    should(replies.at(-1)).eql({ type: 'failed', id: 8, code: 'transcribe-failed', message: 'the program trapped' });
  });

  it('does not remember a failed load: the next message tries again', async () => {
    const { core, replies, loads } = setup({ failLoads: 1 });
    await core.handle({ type: 'load', model: MODEL.id });
    await core.handle(take(1, 'en'));
    should(replies[0]).eql({ type: 'failed', id: null, code: 'load-failed', message: 'no memory' });
    should(replies.at(-1)).eql({ type: 'result', id: 1, text: 'hello there' });
    should(loads()).equal(2);
  });

  it('passes on the install problems a read names (not installed, changed on disk)', async () => {
    const replies: TinyWorkerReply[] = [];
    const core = new TinyWorkerCore({
      read: () => Promise.reject(Object.assign(new Error('The model is not installed.'), { code: 'not-installed' })),
      runtime: { load: () => Promise.reject(new Error('unused')) },
      post: reply => replies.push(reply),
      now: () => 0,
      lookup: () => MODEL,
    });
    await core.handle({ type: 'load', model: MODEL.id });
    should(replies).eql([{ type: 'failed', id: null, code: 'not-installed', message: 'The model is not installed.' }]);
  });

  it('runs the self-test on one second of quiet, in a language of the pack, and says it passed', async () => {
    const { core, replies, heard } = setup({ text: '' });
    await core.handle({ type: 'load', model: GERMAN.id });
    await core.handle({ type: 'self-test', id: 9 });
    should(replies.at(-1)).eql({ type: 'result', id: 9, text: '' });
    should(heard).eql([{ samples: SELF_TEST_SAMPLES, language: 'fr' }]);
    should(SELF_TEST_SAMPLES).equal(16_000);
  });

  it('fails the self-test with the reason when the model will not load or will not decode', async () => {
    const broken = setup({ failTranscribe: true });
    await broken.core.handle({ type: 'load', model: MODEL.id });
    await broken.core.handle({ type: 'self-test', id: 1 });
    should(broken.replies.at(-1)).eql({
      type: 'failed',
      id: 1,
      code: 'transcribe-failed',
      message: 'the program trapped',
    });
    const unloadable = setup({ failLoads: 5 });
    await unloadable.core.handle({ type: 'load', model: MODEL.id });
    await unloadable.core.handle({ type: 'self-test', id: 2 });
    should(unloadable.replies.at(-1)).eql({ type: 'failed', id: 2, code: 'load-failed', message: 'no memory' });
  });

  it('reads the relaxed-SIMD build only where the browser says it can run it', async () => {
    const plain = setup();
    await plain.core.handle({ type: 'load', model: MODEL.id });
    await plain.core.handle(take(1, 'en'));
    const fast = setup({ relaxed: true });
    await fast.core.handle({ type: 'load', model: MODEL.id });
    await fast.core.handle(take(1, 'en'));
    should(plain.reads).eql([{ model: MODEL.id, relaxed: false }]);
    should(fast.reads).eql([{ model: MODEL.id, relaxed: true }]);
  });

  it('answers messages one at a time, in the order they came', async () => {
    const { core, replies } = setup();
    void core.handle({ type: 'load', model: MODEL.id });
    void core.handle(take(1, 'en'));
    await core.handle(take(2, 'en'));
    should(replies.map(reply => (reply.type === 'ready' ? 'ready' : reply.type === 'result' ? reply.id : 'x'))).eql([
      'ready',
      1,
      2,
    ]);
  });

  it('ignores a message that is not its own, and a model id that is not a TinyASR pack', async () => {
    const { core, replies, loads } = setup();
    for (const junk of [
      null,
      'load',
      42,
      {},
      { type: 'transcribe' },
      { type: 'transcribe', id: 1.5 },
      { type: 'stream-open', id: 1 },
    ])
      await core.handle(junk);
    await core.handle({ type: 'load', model: 'parakeet-tdt-110m' });
    await core.handle(take(1, 'en'));
    // Neither the load of a model that is not a TinyASR pack nor the take after it finds a model to load.
    should(loads()).equal(0);
    should(replies.map(reply => reply.type)).eql(['failed', 'failed']);
  });
});

describe('parseTinyRequest', () => {
  it('reads a take with its language, and a take with none', () => {
    const samples = new Float32Array(2);
    should(parseTinyRequest({ type: 'transcribe', id: 1, samples, language: 'es' })).eql({
      type: 'transcribe',
      id: 1,
      samples,
      language: 'es',
    });
    should(parseTinyRequest({ type: 'transcribe', id: 1, samples })).eql({
      type: 'transcribe',
      id: 1,
      samples,
      language: null,
    });
    should(parseTinyRequest({ type: 'transcribe', id: 1, samples: [1, 2] })).be.null();
    should(parseTinyRequest({ type: 'self-test', id: 2 })).eql({ type: 'self-test', id: 2 });
    should(parseTinyRequest({ type: 'load', model: 5 })).be.null();
  });
});

describe('languageProblem', () => {
  it('says nothing for a language of the pack and a sentence for anything else', () => {
    should(languageProblem(MODEL, 'uk')).be.null();
    should(languageProblem(MODEL, 'de')).containEql('hears en, ru, uk, not de');
    should(languageProblem(MODEL, null)).containEql('needs to be told the language');
  });
});

describe('supportsRelaxedSimd', () => {
  it('asks the browser to validate the probe, and reads a refusal or a throw as "no"', () => {
    const seen: Uint8Array[] = [];
    should(
      supportsRelaxedSimd(bytes => {
        seen.push(bytes);
        return true;
      }),
    ).be.true();
    should(supportsRelaxedSimd(() => false)).be.false();
    should(
      supportsRelaxedSimd(() => {
        throw new Error('no WebAssembly');
      }),
    ).be.false();
    should(seen[0]).equal(RELAXED_SIMD_PROBE);
  });

  it('probes with a real WebAssembly module header', () => {
    should([...RELAXED_SIMD_PROBE.slice(0, 8)]).eql([0, 97, 115, 109, 1, 0, 0, 0]);
  });
});
