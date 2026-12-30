import type { HeardWord, TinyLanguage } from '../../../contract/index.ts';
import { tinyHeard } from '../../../contract/index.ts';
import { SPEECH_SAMPLE_RATE } from '../engine/protocol.ts';
import type { TinyCPort } from './port.ts';

/** The longest sound that reaches the library at once. A turn is seconds long; this is what a broken caller cannot go over. */
export const TINY_MAX_SAMPLES = 15 * 60 * SPEECH_SAMPLE_RATE;
/** The most text one take may answer: more is no speech. */
export const TINY_MAX_CHARS = 64_000;
/** How much of a word's end its last piece takes: TinyASR says where a word starts and ends, not its pieces. */
const LAST_PIECE_MS = 80;

interface Piece {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** Set right behind the word before it, with no space. */
  readonly join?: boolean;
}

const isPiece = (value: unknown): value is Piece => {
  const piece = value as Partial<Piece> | null;
  return (
    typeof piece === 'object' &&
    piece !== null &&
    typeof piece.text === 'string' &&
    Number.isFinite(piece.start) &&
    Number.isFinite(piece.end)
  );
};

/** The words with their times out of the library's answers. An answer that is not what `tinyasr.h` says is an error, never half a text. */
export function wordsOf(answers: readonly string[]): HeardWord[] {
  const words: HeardWord[] = [];
  let length = 0;
  for (const answer of answers) {
    const pieces: unknown = JSON.parse(answer);
    if (!Array.isArray(pieces) || !pieces.every(isPiece)) throw new Error('TinyASR answered something else');
    for (const piece of pieces) {
      const text = piece.text.trim();
      if (text === '') continue;
      length += text.length + 1;
      if (length > TINY_MAX_CHARS) throw new Error('TinyASR answered more than speech can be');
      const startMs = Math.max(0, Math.round(piece.start * 1000));
      const endMs = Math.max(startMs, Math.round(piece.end * 1000));
      const lastMs = Math.max(startMs, endMs - LAST_PIECE_MS);
      const before = words.at(-1);
      if (piece.join === true && before !== undefined)
        words[words.length - 1] = { text: before.text + text, startMs: before.startMs, lastMs, endMs };
      else words.push({ text, startMs, lastMs, endMs });
    }
  }
  return words;
}

/**
 * THE MODELS ONE SPEECH THREAD HOLDS, by pack: two people who speak different languages are heard by one thread, one after the other. Every
 * sound is looked at before it reaches the library: only numbers, no longer than {@link TINY_MAX_SAMPLES}, in a language of a loaded pack.
 */
export class TinyModels {
  private readonly loaded = new Map<TinyLanguage, object>();
  private readonly handles = new Set<object>();

  constructor(
    private readonly port: TinyCPort,
    private readonly threads: number,
  ) {}

  add(languages: readonly TinyLanguage[], model: Uint8Array, finder: Uint8Array): void {
    if (languages.every(language => this.loaded.has(language))) return;
    const handle = this.port.load(model, finder);
    this.handles.add(handle);
    this.port.setThreads(handle, this.threads);
    for (const language of languages) this.loaded.set(language, handle);
  }

  hear(samples: Float32Array, language: TinyLanguage): { readonly text: string; readonly words: readonly HeardWord[] } {
    const handle = this.loaded.get(language);
    if (handle === undefined) throw new Error('TinyASR has no model loaded for that language');
    if (samples.length > TINY_MAX_SAMPLES) throw new Error('that sound is too long');
    if (samples.length === 0) return { text: '', words: [] };
    if (!samples.every(Number.isFinite)) throw new Error('that sound is damaged');
    const words = tinyHeard(search => wordsOf(this.port.hear(handle, samples, language, search)));
    return { text: words.map(word => word.text).join(' '), words };
  }

  free(): void {
    for (const handle of this.handles) this.port.free(handle);
    this.handles.clear();
    this.loaded.clear();
  }
}
