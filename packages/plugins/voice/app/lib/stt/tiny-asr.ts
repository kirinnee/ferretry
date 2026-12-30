/**
 * TINYASR'S WEBASSEMBLY BEHIND ONE CALL — the program's C-style exports (single thread) turned into `whole(samples,
 * language)`: it hears a whole recording and answers its text. It needs only the bytes of the program, so it runs in a
 * browser worker (`app/worker/tiny-worker.ts`) and in a suite alike.
 *
 * The exports take and give memory by address: every string and every sample buffer is copied into the program's own
 * memory, used, and given back before the call returns, so nothing of one take is left for the next.
 *
 * SEARCH. {@link TINY_SEARCHES} is the one place the searches are chosen, in the order they are tried. The maker's default
 * (0, a wide search) loses the fewest words but can write NOTHING for some single short words ("yes", "stop") and for some
 * accented or distant recordings; the narrow search (1, greedy) writes where it is empty. So a take is heard wide first, and
 * narrow only where wide wrote nothing (measured 2026-12-30: fewest empty takes, a tenth to a quarter more time).
 */

/** The searches in the order they are tried: 0 is the maker's default (wide), 1 is the narrow (greedy) one. */
export const TINY_SEARCHES: readonly number[] = [0, 1];

/** The 16 kHz mono samples are fed in pieces of 5 s, as the program's own file reader is. */
const PIECE_SAMPLES = 80_000;
const ERROR_BYTES = 512;
const FLOAT_BYTES = 4;

/** The exports this module calls. */
interface TinyExports {
  readonly memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_load(asr: number, asrLength: number, vad: number, vadLength: number, err: number, errLength: number): number;
  tinyasr_file_new(model: number, language: number, beam: number, err: number, errLength: number): number;
  tinyasr_file_push(file: number, pcm: number, n: number): void;
  tinyasr_file_finish(file: number): void;
  tinyasr_file_next(file: number): number;
  tinyasr_file_free(file: number): void;
}

/** One word the program wrote. */
interface Word {
  readonly text: string;
  /** It belongs to the word before it, with no space. */
  readonly join?: boolean;
}

const said = (words: readonly Word[]): string =>
  words
    .map((word, index) => `${index > 0 && word.join !== true ? ' ' : ''}${word.text}`)
    .join('')
    .trim();

const isWords = (value: unknown): value is Word[] =>
  Array.isArray(value) && value.every(word => typeof (word as { text?: unknown } | null)?.text === 'string');

/**
 * The samples with every value that is no number (NaN) or endless (Infinity) made 0: the program is never fed one, whatever
 * a device's microphone or a buggy driver hands over. The same array comes back when nothing needs changing.
 */
export const finiteSamples = (samples: Float32Array): Float32Array => {
  let clean: Float32Array | null = null;
  for (let at = 0; at < samples.length; at += 1) {
    if (Number.isFinite(samples[at])) continue;
    clean ??= samples.slice();
    clean[at] = 0;
  }
  return clean ?? samples;
};

export class TinyAsr {
  #model = 0;

  private constructor(private readonly x: TinyExports) {}

  /** Make the program from its bytes. */
  static async start(wasm: BufferSource): Promise<TinyAsr> {
    const made = await WebAssembly.instantiate(await WebAssembly.compile(wasm), {
      env: { now: () => performance.now() / 1000 },
    });
    return new TinyAsr(made.exports as unknown as TinyExports);
  }

  /** Load the speech model and the voice finder (both already unpacked). Throws the program's own reason when it refuses. */
  load(asr: Uint8Array, vad: Uint8Array): void {
    const a = this.#put(asr);
    const v = this.#put(vad);
    try {
      this.#model = this.#asking(err => this.x.tinyasr_load(a, asr.length, v, vad.length, err, ERROR_BYTES));
    } finally {
      this.x.tinyasr_dealloc(a, asr.length);
      this.x.tinyasr_dealloc(v, vad.length);
    }
  }

  /**
   * The text of a take: heard with each search of {@link TINY_SEARCHES} in turn, the first that writes anything. Empty only
   * when every search wrote nothing.
   */
  heard(samples: Float32Array, language: string): string {
    for (const beam of TINY_SEARCHES) {
      const text = this.whole(samples, language, beam);
      if (text !== '') return text;
    }
    return '';
  }

  /** The whole recording at once, as after Stop, with one search. `language` is a two-letter code the loaded pack speaks. */
  whole(heardSamples: Float32Array, language: string, beam: number): string {
    const samples = finiteSamples(heardSamples);
    const word = this.#word(language);
    let file: number;
    try {
      file = this.#asking(err => this.x.tinyasr_file_new(this.#model, word.at, beam, err, ERROR_BYTES));
    } finally {
      this.x.tinyasr_dealloc(word.at, word.length);
    }
    const out: Word[] = [];
    const drain = (): void => {
      for (let next = this.x.tinyasr_file_next(file); next !== 0; next = this.x.tinyasr_file_next(file)) {
        const words: unknown = JSON.parse(this.#read(next));
        if (isWords(words)) out.push(...words);
      }
    };
    try {
      for (let at = 0; at < samples.length; at += PIECE_SAMPLES) {
        this.#withSamples(samples.subarray(at, at + PIECE_SAMPLES), (pointer, count) =>
          this.x.tinyasr_file_push(file, pointer, count),
        );
        drain();
      }
      this.x.tinyasr_file_finish(file);
      drain();
    } finally {
      this.x.tinyasr_file_free(file);
    }
    return said(out);
  }

  #asking(make: (err: number) => number): number {
    const err = this.x.tinyasr_alloc(ERROR_BYTES);
    new Uint8Array(this.x.memory.buffer)[err] = 0;
    try {
      const made = make(err);
      if (made === 0) {
        const why = this.#read(err);
        throw new Error(why === '' ? 'The speech program refused without a reason.' : why);
      }
      return made;
    } finally {
      this.x.tinyasr_dealloc(err, ERROR_BYTES);
    }
  }

  #put(bytes: Uint8Array): number {
    const at = this.x.tinyasr_alloc(bytes.length);
    new Uint8Array(this.x.memory.buffer).set(bytes, at);
    return at;
  }

  /** A text as a zero-ended string in the program's memory. */
  #word(text: string): { readonly at: number; readonly length: number } {
    const bytes = new TextEncoder().encode(`${text}\0`);
    return { at: this.#put(bytes), length: bytes.length };
  }

  #read(at: number): string {
    const all = new Uint8Array(this.x.memory.buffer);
    let end = at;
    while (all[end] !== 0) end += 1;
    return new TextDecoder().decode(all.slice(at, end));
  }

  #withSamples<T>(samples: Float32Array, use: (pointer: number, count: number) => T): T {
    const pointer = this.x.tinyasr_alloc(samples.length * FLOAT_BYTES);
    new Float32Array(this.x.memory.buffer, pointer, samples.length).set(samples);
    try {
      return use(pointer, samples.length);
    } finally {
      this.x.tinyasr_dealloc(pointer, samples.length * FLOAT_BYTES);
    }
  }
}
