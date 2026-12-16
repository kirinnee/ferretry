/**
 * THE WORD THE REPLY IS SAYING NOW, as words (stop-word echo): the timings of every line the machine speaks (`line-timings.ts`),
 * kept with the words they belong to, read against where the person's ears are in the sound (`ReplyPlayer.position()`, already
 * the AUDIBLE place: the audio clock less the output's own latency). Barge-in asks it, unit by unit, which word of the reply the
 * speaker is saying, so a stop word heard can be matched to the moment the reply said it, and to no other.
 */
import { type SampleCut, wordsOf } from '../../../contract/index.ts';
import type { LineWordsEvent } from '../stream/voice-stream.ts';
import { createLineTimings } from './line-timings.ts';

/**
 * The word sounding at one moment: where it is in the reply (`key`, one per word of the reply), the words it reads as, and where
 * the first of them is in the reply's own word order (`first`; the next are `first + 1`, …). Two words are next to each other
 * where the reply SAID them next to each other, whatever moments they were sampled at (review 3454 r4: a 128 ms capture block
 * can step over an 80 ms "it").
 */
export interface SoundingWords {
  readonly key: string;
  readonly words: readonly string[];
  readonly first: number;
}

export interface WordClock {
  /** Takes in one piece of a line (its text and where each word starts in its sound); a piece sent again counts once. */
  add(piece: LineWordsEvent): void;
  /** The word sounding at `cut` (the player's audible place); `undefined` when nothing sounds or the line has no timings. */
  at(cut: SampleCut | undefined): SoundingWords | undefined;
}

export function createWordClock(): WordClock {
  const timings = createLineTimings();
  /** Per line, each timed word in the order `timings` keeps them: the words it reads as and the order of the first. */
  const lines = new Map<number, { readonly words: readonly string[]; readonly first: number }[]>();
  /** The reply's next word in order, over every line taken in. */
  let next = 0;
  return {
    add(piece) {
      if (!timings.add(piece)) return;
      const tokens = piece.text.match(/\S+/gu) ?? [];
      const line = lines.get(piece.id) ?? [];
      lines.set(piece.id, line);
      for (let index = 0; index < piece.wordsMs.length; index += 1) {
        const words = wordsOf(tokens[index] ?? '');
        line.push({ words, first: next });
        next += words.length;
      }
    },
    at(cut) {
      if (cut === undefined) return undefined;
      const sounding = timings.at(cut.id, cut.samples);
      const timed = sounding === undefined ? undefined : lines.get(cut.id)?.[sounding.word];
      return sounding === undefined || timed === undefined
        ? undefined
        : { key: `${cut.id}:${sounding.word}`, words: timed.words, first: timed.first };
    },
  };
}
