/**
 * THE WORD TIMINGS OF THE LINES THE MACHINE SPEAKS (S4's `wordsMs`), kept per stream line and read against the player's place in
 * the sound. The reading (`machine-speaker.ts`) and the live lines (`live-lines.ts`) both say the same stream's lines, so both
 * answer "which word is sounding now" from this one place. It holds numbers and offsets only, never the words.
 */
import { STREAM_SAMPLE_RATE } from '../../../contract/index.ts';
import type { LineWordsEvent } from '../stream/voice-stream.ts';

/** One word of a line: where its sound starts and where its text ends in the line. */
interface Timed {
  readonly startMs: number;
  readonly charEnd: number;
}

/** The word sounding now in a line: which one, and where it ends in the line's text. */
interface SoundingWord {
  readonly word: number;
  readonly charEnd: number;
}

export interface LineTimings {
  /** Takes in one piece's timings; a piece sent again (same line, same offset) is counted once. Returns whether it was new. */
  add(words: LineWordsEvent): boolean;
  /** The word sounding `samples` into line `id`; `undefined` when the line has no timings. */
  at(id: number, samples: number): SoundingWord | undefined;
}

export function createLineTimings(): LineTimings {
  const lines = new Map<number, { readonly offsets: Set<number>; readonly words: Timed[] }>();
  return {
    add(words) {
      const line = lines.get(words.id) ?? { offsets: new Set<number>(), words: [] };
      lines.set(words.id, line);
      // A piece's caption can repeat (a unit is sent again, or two pieces share one): each is counted once.
      if (line.offsets.has(words.offset)) return false;
      line.offsets.add(words.offset);
      const ends = [...words.text.matchAll(/\S+/gu)].map(match => (match.index ?? 0) + match[0].length);
      words.wordsMs.forEach((startMs, index) => {
        line.words.push({ startMs, charEnd: words.offset + (ends[index] ?? words.text.length) });
      });
      return true;
    },
    at(id, samples) {
      const words = lines.get(id)?.words;
      if (words === undefined || words.length === 0) return undefined;
      const ms = (samples / STREAM_SAMPLE_RATE) * 1000;
      let word = 0;
      for (const [index, each] of words.entries()) if (each.startMs <= ms) word = index;
      return { word, charEnd: words[word]?.charEnd ?? 0 };
    },
  };
}
