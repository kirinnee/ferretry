import { STREAM_SAMPLE_RATE } from '../../../contract/index.ts';

/**
 * WHERE EACH WORD OF A SPOKEN PIECE STARTS (voice r11 S4).
 *
 * The reply voice returns sound and nothing else (its graph has no durations output), so the starts are an ESTIMATE: the span
 * between the piece's first and last audible sample is shared out among its words by their letters (plus one for the gap
 * after a word). Measured against a recognizer's own word times on three spoken lines, the median error was 82 ms and the
 * 90th percentile 213 ms, less than one word (a word is about 250 ms). Pieces are short, so an error never carries across a
 * sentence. Pure and total.
 */

/** Below this, a sample is silence (the voice's lead-in and tail are near zero). */
const AUDIBLE = 0.02 * 32768;

/** How long a stretch the first and last sound are looked for in: 10 ms at 16 kHz. */
const STEP = STREAM_SAMPLE_RATE / 100;

/** The words of a piece, as the voice is given them. */
export const wordsOf = (text: string): string[] => text.split(/\s+/u).filter(word => word.length > 0);

/** What one word weighs: its letters and digits, and one for the gap after it. */
const weight = (word: string): number => word.replace(/[^\p{L}\p{N}]/gu, '').length + 1;

/** The first and last audible sample of `samples`, or the whole piece when none is. */
export function soundSpan(samples: Int16Array): { readonly from: number; readonly to: number } {
  const loud = (at: number): boolean => {
    for (let index = at; index < Math.min(at + STEP, samples.length); index += 1)
      if (Math.abs(samples[index] ?? 0) > AUDIBLE) return true;
    return false;
  };
  let from = 0;
  while (from < samples.length && !loud(from)) from += STEP;
  let to = samples.length;
  while (to > from && !loud(to - STEP)) to -= STEP;
  return from >= to ? { from: 0, to: samples.length } : { from, to: Math.min(to, samples.length) };
}

/**
 * The start of each word of `text`, in whole milliseconds, `lineStartSamples` into the line (the sound of the pieces before
 * this one). Never decreasing; empty when `text` has no words.
 */
export function wordStartsMs(text: string, samples: Int16Array, lineStartSamples: number): number[] {
  const words = wordsOf(text);
  const span = soundSpan(samples);
  const weights = words.map(weight);
  const total = weights.reduce((sum, each) => sum + each, 0);
  let before = 0;
  return words.map((_, index) => {
    const at = lineStartSamples + span.from + (before / total) * (span.to - span.from);
    before += weights[index] ?? 0;
    return Math.round((at / STREAM_SAMPLE_RATE) * 1000);
  });
}
