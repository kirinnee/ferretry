/**
 * Proves the wrapper around TinyASR's WebAssembly exports with a stand-in for the program (its memory is real, its logic is a
 * recording): the program is made from bytes with a clock import, the model and the voice finder are copied in and given back,
 * a take goes in 5-second pieces in the language it was told with the narrow search, the words come back joined the way the
 * program says (a piece that belongs to the word before it takes no space), an empty answer is an empty text, every buffer
 * is given back even when something throws, and a refusal reads as the program's own reason.
 */

import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import { finiteSamples, TINY_SEARCHES, TinyAsr } from '../../../../app/lib/stt/tiny-asr.ts';

interface Recorded {
  loaded: { asr: number[]; vad: number[] } | null;
  files: { language: string; beam: number }[];
  pushes: number[];
  /** The values of every sample the program was fed, in order. */
  fed: number[];
  finished: number;
  freed: number;
  allocated: Map<number, number>;
  imports: unknown;
}

interface Script {
  /** Words to answer after each push, by push number; one JSON array each. */
  readonly afterPush?: readonly string[];
  /** Words to answer after finish. */
  readonly afterFinish?: string;
  /** The program's reason for refusing a load / a new file (empty: refuses without one). */
  readonly refuseLoad?: string;
  readonly refuseFile?: string;
  readonly pushThrows?: boolean;
}

const originalCompile = WebAssembly.compile;
const originalInstantiate = WebAssembly.instantiate;

afterEach(() => {
  Object.assign(WebAssembly, { compile: originalCompile, instantiate: originalInstantiate });
});

const standIn = (script: Script = {}): Recorded => {
  const memory = new WebAssembly.Memory({ initial: 64 });
  const recorded: Recorded = {
    loaded: null,
    files: [],
    pushes: [],
    fed: [],
    finished: 0,
    freed: 0,
    allocated: new Map(),
    imports: null,
  };
  let next = 1024;
  let owned = 3_000_000;
  const queue: string[] = [];
  const bytes = (): Uint8Array => new Uint8Array(memory.buffer);
  const textAt = (at: number): string => {
    const all = bytes();
    let end = at;
    while (all[end] !== 0) end += 1;
    return new TextDecoder().decode(all.slice(at, end));
  };
  const write = (text: string, at: number): void => {
    const encoded = new TextEncoder().encode(`${text}\0`);
    bytes().set(encoded, at);
  };
  const exportsOf = {
    memory,
    tinyasr_alloc: (n: number): number => {
      const at = next;
      next += Math.ceil((n + 8) / 8) * 8;
      recorded.allocated.set(at, n);
      return at;
    },
    tinyasr_dealloc: (p: number, n: number): void => {
      if (recorded.allocated.get(p) !== n) throw new Error(`dealloc of ${p} with ${n}`);
      recorded.allocated.delete(p);
    },
    tinyasr_load: (a: number, an: number, v: number, vn: number, err: number): number => {
      recorded.loaded = { asr: [...bytes().slice(a, a + an)], vad: [...bytes().slice(v, v + vn)] };
      if (script.refuseLoad !== undefined) {
        write(script.refuseLoad, err);
        return 0;
      }
      return 7;
    },
    tinyasr_file_new: (_model: number, language: number, beam: number, err: number): number => {
      recorded.files.push({ language: textAt(language), beam });
      if (script.refuseFile !== undefined) {
        write(script.refuseFile, err);
        return 0;
      }
      return 11;
    },
    tinyasr_file_push: (_file: number, pcm: number, n: number): void => {
      if (script.pushThrows === true) throw new Error('the program trapped');
      recorded.pushes.push(n);
      recorded.fed.push(...new Float32Array(memory.buffer, pcm, n));
      const words = script.afterPush?.[recorded.pushes.length - 1];
      if (words !== undefined) queue.push(words);
    },
    tinyasr_file_finish: (): void => {
      recorded.finished += 1;
      if (script.afterFinish !== undefined) queue.push(script.afterFinish);
    },
    tinyasr_file_next: (): number => {
      const answer = queue.shift();
      if (answer === undefined) return 0;
      const at = owned;
      owned += 512;
      write(answer, at);
      return at;
    },
    tinyasr_file_free: (): void => {
      recorded.freed += 1;
    },
  };
  Object.assign(WebAssembly, {
    compile: () => Promise.resolve({}),
    instantiate: (_module: unknown, imports: unknown) => {
      recorded.imports = imports;
      return Promise.resolve({ exports: exportsOf });
    },
  });
  return recorded;
};

const loaded = async (script: Script = {}) => {
  const recorded = standIn(script);
  const tiny = await TinyAsr.start(new Uint8Array([0]));
  tiny.load(new Uint8Array([1, 2, 3]), new Uint8Array([9, 8]));
  return { tiny, recorded };
};

describe('TinyAsr', () => {
  it('is made from the program’s bytes with a clock in seconds, and takes the model and the voice finder in', async () => {
    const { recorded } = await loaded();
    const clock = (recorded.imports as { env: { now(): number } }).env.now();
    should(clock).be.a.Number();
    should(clock).be.below(1e9);
    should(recorded.loaded).eql({ asr: [1, 2, 3], vad: [9, 8] });
    should(recorded.allocated.size).equal(0);
  });

  it('reads a take in 5-second pieces, in the language it was told, with the wide search first', async () => {
    const { tiny, recorded } = await loaded({
      afterPush: ['[{"text":"hello"}]', '[{"text":"there"}]', '[]'],
      afterFinish: '[{"text":"friend"}]',
    });
    const text = tiny.heard(new Float32Array(200_000), 'de');
    should(recorded.pushes).eql([80_000, 80_000, 40_000]);
    should(recorded.files).eql([{ language: 'de', beam: 0 }]);
    should([...TINY_SEARCHES]).eql([0, 1]);
    should(text).equal('hello there friend');
    should(recorded.finished).equal(1);
    should(recorded.freed).equal(1);
    should(recorded.allocated.size).equal(0);
  });

  it('never feeds the program sound that is no number: NaN and endless values reach it as 0, the rest unchanged', async () => {
    const { tiny, recorded } = await loaded();
    const sound = new Float32Array([0.25, Number.NaN, -0.5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1]);
    tiny.whole(sound, 'en', 0);
    should(recorded.fed).eql([0.25, 0, -0.5, 0, 0, 1]);
    should(recorded.freed).equal(1);
    // the caller's own samples are not changed
    should(Number.isNaN(sound[1])).be.true();
  });

  it('takes the search from the caller when it is given one', async () => {
    const { tiny, recorded } = await loaded();
    tiny.whole(new Float32Array(10), 'en', 1);
    should(recorded.files).eql([{ language: 'en', beam: 1 }]);
  });

  it('tries the narrow search only where the wide one wrote nothing, and says nothing only when both did', async () => {
    const wideWrites = await loaded({ afterFinish: '[{"text":"yes"}]' });
    should(wideWrites.tiny.heard(new Float32Array(10), 'en')).equal('yes');
    should(wideWrites.recorded.files).eql([{ language: 'en', beam: 0 }]);
    const neither = await loaded();
    should(neither.tiny.heard(new Float32Array(10), 'en')).equal('');
    should(neither.recorded.files).eql([
      { language: 'en', beam: 0 },
      { language: 'en', beam: 1 },
    ]);
  });

  it('joins a piece that belongs to the word before it without a space', async () => {
    const { tiny } = await loaded({
      afterFinish: '[{"text":"I"},{"text":"don"},{"text":"\'t","join":true},{"text":"know"},{"text":".","join":true}]',
    });
    should(tiny.whole(new Float32Array(10), 'en', 1)).equal("I don't know.");
  });

  it('answers an empty text when the program wrote nothing, and still gives everything back', async () => {
    const { tiny, recorded } = await loaded();
    should(tiny.whole(new Float32Array(0), 'en', 1)).equal('');
    should(recorded.pushes).eql([]);
    should(recorded.freed).equal(1);
    should(recorded.allocated.size).equal(0);
  });

  it('ignores an answer that is not a list of words', async () => {
    const { tiny } = await loaded({ afterFinish: '{"text":"nope"}' });
    should(tiny.whole(new Float32Array(10), 'en', 1)).equal('');
  });

  it('gives the file and every buffer back when the program throws in the middle of a take', async () => {
    const { tiny, recorded } = await loaded({ pushThrows: true });
    should(() => tiny.whole(new Float32Array(10), 'en')).throw('the program trapped');
    should(recorded.freed).equal(1);
    should(recorded.allocated.size).equal(0);
  });

  it('says the program’s own reason when it refuses the model, and a plain one when it gives none', async () => {
    standIn({ refuseLoad: 'the model file is damaged' });
    const refused = await TinyAsr.start(new Uint8Array([0]));
    should(() => refused.load(new Uint8Array([1]), new Uint8Array([2]))).throw('the model file is damaged');
    standIn({ refuseLoad: '' });
    const silent = await TinyAsr.start(new Uint8Array([0]));
    should(() => silent.load(new Uint8Array([1]), new Uint8Array([2]))).throw(
      'The speech program refused without a reason.',
    );
  });

  it('says the program’s reason when it refuses a language, and leaks nothing', async () => {
    const { tiny, recorded } = await loaded({ refuseFile: 'no such language: xx' });
    should(() => tiny.whole(new Float32Array(10), 'xx')).throw('no such language: xx');
    should(recorded.freed).equal(0);
    should(recorded.allocated.size).equal(0);
  });
});

describe('finiteSamples', () => {
  it('gives back the very same array when every value is a number', () => {
    const sound = new Float32Array([0, 0.5, -1]);
    should(finiteSamples(sound)).equal(sound);
  });

  it('copies and zeroes only the values that are no number or endless', () => {
    const sound = new Float32Array([1, Number.NaN, Number.POSITIVE_INFINITY, 2]);
    const clean = finiteSamples(sound);
    should(clean).not.equal(sound);
    should([...clean]).eql([1, 0, 0, 2]);
    should(Number.isNaN(sound[1])).be.true();
  });
});
