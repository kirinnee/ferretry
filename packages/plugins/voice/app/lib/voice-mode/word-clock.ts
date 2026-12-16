/**
 * THE WORD THE REPLY IS SAYING NOW, as words (stop-word echo): the timings of every line the machine speaks (`line-timings.ts`),
 * kept with the words they belong to, read against where the person's ears are in the sound (`ReplyPlayer.position()`, already
 * the AUDIBLE place: the audio clock less the output's own latency). Barge-in asks it, unit by unit, which word of the reply the
 * speaker is saying, so a stop word heard can be matched to the moment the reply said it, and to no other.
 */
import { type SampleCut, wordsOf } from '../../../contract/index.ts';
import type { LineWordsEvent } from '../stream/voice-stream.ts';
import { createLineTimings } from './line-timings.ts';

/** The word sounding at one moment: where it is in the reply (`key`, one per word of the reply) and the words it reads as. */
export interface SoundingWords {
  readonly key: string;
  readonly words: readonly string[];
}

export interface WordClock {
  /** Takes in one piece of a line (its text and where each word starts in its sound); a piece sent again counts once. */
  add(piece: LineWordsEvent): void;
  /** The word sounding at `cut` (the player's audible place); `undefined` when nothing sounds or the line has no timings. */
  at(cut: SampleCut | undefined): SoundingWords | undefined;
}

export function createWordClock(): WordClock {
  const timings = createLineTimings();
  /** Per line, the words each timed word reads as, in the order `timings` keeps them. */
  const lines = new Map<number, (readonly string[])[]>();
  return {
    add(piece) {
      if (!timings.add(piece)) return;
      const tokens = piece.text.match(/\S+/gu) ?? [];
      const line = lines.get(piece.id) ?? [];
      lines.set(piece.id, line);
      for (let index = 0; index < piece.wordsMs.length; index += 1) line.push(wordsOf(tokens[index] ?? ''));
    },
    at(cut) {
      if (cut === undefined) return undefined;
      const sounding = timings.at(cut.id, cut.samples);
      const words = sounding === undefined ? undefined : lines.get(cut.id)?.[sounding.word];
      return sounding === undefined || words === undefined ? undefined : { key: `${cut.id}:${sounding.word}`, words };
    },
  };
}
