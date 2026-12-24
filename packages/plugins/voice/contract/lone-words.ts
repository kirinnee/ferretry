import { wordsOf } from './backchannel.ts';

/**
 * A TURN THAT IS ONLY A NOISE, SAID IN SILENCE. Pure and total: it reads a turn's final words and says which kind of lone noise they
 * are, or nothing for everything else. Said over a sounding reply such a turn is `backchannel.ts`'s; this is for the quiet, where
 * every turn used to be sent.
 *
 *   - A NOD (`okay`, `right`, `sure`, `got it`, `mm-hm`) answers a ferret that waits, and is only a nod to one that works.
 *   - A NOISE (`um`, `hmm`, `oh`) is a breath or the start of a sentence, whatever the ferret does.
 *   - A LETTER (`S.`) answers a ferret that waits ("B"), and is a cut-off sound to one that works.
 *   - `a` is a word AND a letter: always an answer, never held as the start of a sentence.
 *
 * `yes`, `yeah`, `no`, `stop`, a number and every other word are not here: they are always sent. So is anything with a question
 * mark ("Right?"), which asks. ENGLISH ONLY, like the other lists: another language has no entry, so its words are sent.
 */
type LoneWords = 'nod' | 'noise' | 'letter' | 'a';

const NODS: ReadonlySet<string> = new Set(['ok', 'okay', 'right', 'sure', 'mhm']);
const NOD_PHRASES: ReadonlySet<string> = new Set(['got it', 'mm hm', 'mm hmm', 'uh huh']);
const NOISES: ReadonlySet<string> = new Set(['mm', 'mmm', 'hm', 'hmm', 'uh', 'um', 'er', 'erm', 'ah', 'oh']);

export function loneWords(text: string): LoneWords | undefined {
  const words = wordsOf(text);
  if (words.length === 0 || /[?？]/u.test(text)) return undefined;
  const [first] = words;
  if (words.length === 1 && first === 'a') return 'a';
  // "I" is the start of a sentence, held as one already (`looksUnfinished`).
  if (words.length === 1 && first !== undefined && /^[b-hj-z]$/u.test(first)) return 'letter';
  let nod = false;
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? '';
    if (NOD_PHRASES.has(`${word} ${words[at + 1] ?? ''}`)) {
      nod = true;
      at += 1;
    } else if (NODS.has(word)) nod = true;
    else if (!NOISES.has(word)) return undefined;
  }
  return nod ? 'nod' : 'noise';
}
