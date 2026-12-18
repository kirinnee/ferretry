/**
 * THE PHRASE BANK for the reply cell: short real phrases of a LibriSpeech voice ("yes", "no, the other one", "wait"), found without a
 * transcript by cutting a clip at its pauses, then read by the speech engine so each phrase is classed by what it SAYS:
 *
 *   stop   : a bare stop word and nothing else (`isStopWordOnly`: "Stop.", "Wait.", "Hold on."): the product treats it as the cut itself;
 *   answer : starts with yes / no / okay / sure, at most six words ("yes do it", "no the other one"): a reply to the machine;
 *   short  : any other phrase of one to five words.
 *
 * LibriSpeech is read speech from books, so a voice rarely says "Stop." alone: a voice with no `stop` phrase has none in the cell, and the
 * report says so. Nothing is synthesised: every phrase is the person's own recorded voice.
 */
import { isStopWordOnly } from '../../../contract/backchannel.ts';
import { type Clip, type Library, phraseSegments } from './clips.ts';
import { rng } from './mix.ts';

export type PhraseClass = 'stop' | 'answer' | 'short';

export interface Phrase {
  readonly clip: Clip;
  readonly text: string;
  readonly cls: PhraseClass;
}

const ANSWER = /^\s*(yes|yeah|yep|no|nope|okay|ok|sure|right|alright)\b/iu;

const wordCount = (text: string): number => text.split(/[^\p{L}\p{N}']+/u).filter(word => word !== '').length;

/** The class a phrase said as `text` belongs to, or `undefined` when it is not a short phrase at all. */
function classOf(text: string): PhraseClass | undefined {
  const words = wordCount(text);
  if (words === 0 || words > 6) return undefined;
  if (isStopWordOnly(text)) return 'stop';
  if (ANSWER.test(text)) return 'answer';
  return words <= 5 ? 'short' : undefined;
}

/** Cuts and reads up to `clips` clips of one voice (chosen by `seed`), keeping the phrases that classify. */
export async function phraseBank(
  library: Library,
  speaker: string,
  transcribe: (samples: Float32Array) => Promise<string>,
  options: { readonly clips: number; readonly seed: number },
  /** What the engine heard in each phrase before, by phrase id: a phrase is read once across runs (the cut is deterministic). */
  heard: Map<string, string> = new Map(),
): Promise<Phrase[]> {
  const random = rng(options.seed);
  const clips = [...(library.speakers.get(speaker) ?? [])].sort(() => random() - 0.5).slice(0, options.clips);
  const out: Phrase[] = [];
  for (const clip of clips)
    for (const part of phraseSegments(clip, 0.35, 2.6)) {
      const known = heard.get(part.id);
      const text = (known ?? (await transcribe(part.samples))).trim();
      heard.set(part.id, text);
      const cls = classOf(text);
      if (cls !== undefined) out.push({ clip: part, text, cls });
    }
  return out;
}

/** How many phrases of each class a bank holds. */
export const countClasses = (bank: readonly Phrase[]): Record<PhraseClass, number> => ({
  stop: bank.filter(phrase => phrase.cls === 'stop').length,
  answer: bank.filter(phrase => phrase.cls === 'answer').length,
  short: bank.filter(phrase => phrase.cls === 'short').length,
});

/** A phrase made by the reply voice (the only voice the gate can have say a given sentence): its clip is named for the words. */
export const madePhrase = (speaker: string, text: string, samples: Float32Array, cls: PhraseClass): Phrase => ({
  clip: { id: `${speaker}:${text}`, speaker, samples },
  text,
  cls,
});

/** The same sound as another voice: replayed at `ratio` of the speed (lower is a deeper voice), by linear resampling. */
export function shifted(samples: Float32Array, ratio: number): Float32Array {
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let index = 0; index < out.length; index += 1) {
    const at = index * ratio;
    const low = Math.floor(at);
    const frac = at - low;
    out[index] =
      (samples[low] as number) * (1 - frac) + (samples[Math.min(samples.length - 1, low + 1)] as number) * frac;
  }
  return out;
}
