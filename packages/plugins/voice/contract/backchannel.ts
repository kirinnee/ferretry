/**
 * WHAT A FEW HEARD WORDS ARE WORTH (voice noise plan N1). Pure and total: it reads the words the machine's own speech
 * recognition already wrote for an open turn, and says whether they are a real interruption.
 *
 *   - A BACKCHANNEL is the little noise a listener makes to say "I am here" (`mm-hm`, `yeah`, `okay`, `got it`). It is not a
 *     turn: said over the reply it must not stop it, and a turn that is nothing else, said over the reply, is dropped.
 *   - A STOP WORD (`stop`, `wait`, `hold on`, `no`, `pause`, `cancel`, `shut up`) is one word that is enough to stop the reply.
 *   - A REAL WORD is any other word. Two of them stop the reply; three stop the ferret's work.
 *
 * ENGLISH ONLY, on purpose: another language has no entry here, so every word of it is a real word and the "two real words"
 * rule still holds (a backchannel in another language can stop a reply; that is the declared gap, never a lost message).
 *
 * Both sides read the same lists: the page decides on interim words (`barge-confirm.ts`, `speech-wins.ts`), and the machine
 * decides on a turn's final words (`session.ts`), so one fact has one owner.
 */

/** Single words that are only a listener's noise. A hyphenated one (`mm-hm`, `uh-huh`) is read as its parts. */
const BACKCHANNEL_WORDS: ReadonlySet<string> = new Set([
  'mm',
  'mmm',
  'mhm',
  'hm',
  'hmm',
  'huh',
  'uh',
  'um',
  'ah',
  'oh',
  'yeah',
  'yep',
  'yes',
  'ok',
  'okay',
  'right',
  'sure',
  'cool',
  'nice',
]);

/** What recognition writes for a hesitation: neither echo nor not-echo, and never more than a bare stop. */
export const FILLERS: ReadonlySet<string> = new Set(['uh', 'um', 'er', 'mm']);

/** Two-word backchannels, read before the single words. */
const BACKCHANNEL_PHRASES: readonly (readonly [string, string])[] = [
  ['got', 'it'],
  ['i', 'see'],
];

const STOP_WORDS: ReadonlySet<string> = new Set(['stop', 'wait', 'no', 'pause', 'cancel']);
/** Stop words that are ONLY a cut. "no" is left out: it stops the reply, but it is also a real answer, so it is still sent. */
const CUT_ONLY_WORDS: ReadonlySet<string> = new Set(['stop', 'wait', 'pause', 'cancel']);
const STOP_PHRASES: readonly (readonly [string, string])[] = [
  ['hold', 'on'],
  ['shut', 'up'],
];

/** Lower-case letters and digits; an apostrophe stays inside a word, and everything else (a hyphen, punctuation) splits. */
export function wordsOf(text: string): readonly string[] {
  return text
    .toLowerCase()
    .replace(/['’]/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length > 0);
}

const startsPhrase = (words: readonly string[], at: number, phrases: readonly (readonly [string, string])[]): boolean =>
  phrases.some(([first, second]) => words[at] === first && words[at + 1] === second);

/** The words that are NOT backchannel, in order. */
function realWords(text: string): readonly string[] {
  const words = wordsOf(text);
  const real: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (word === undefined) continue;
    if (startsPhrase(words, at, BACKCHANNEL_PHRASES)) {
      at += 1;
      continue;
    }
    if (!BACKCHANNEL_WORDS.has(word)) real.push(word);
  }
  return real;
}

/** How many words are not backchannel. A stop word counts as one; use {@link hasStopWord} for it. */
export function countRealWords(text: string): number {
  return realWords(text).length;
}

/** True when there are words and every one of them is backchannel (`Mm-hm.`, `Yeah, okay.`, `Got it`). */
export function isBackchannel(text: string): boolean {
  return wordsOf(text).length > 0 && realWords(text).length === 0;
}

/**
 * Which of these words (as {@link wordsOf} gives them) belong to a stop: a stop word, or either word of a stop phrase
 * ("hold on", "shut up"). The words that repair or rewrite a turn read it, so no repair can lose a stop.
 */
export function stopMarks(words: readonly string[]): readonly boolean[] {
  const marks = words.map(() => false);
  for (let at = 0; at < words.length; at += 1) {
    if (STOP_WORDS.has(words[at] ?? '')) marks[at] = true;
    if (startsPhrase(words, at, STOP_PHRASES)) {
      marks[at] = true;
      marks[at + 1] = true;
    }
  }
  return marks;
}

/** True when the words hold a word that stops the reply by itself. */
export function hasStopWord(text: string): boolean {
  const words = wordsOf(text);
  return words.some((word, at) => STOP_WORDS.has(word) || startsPhrase(words, at, STOP_PHRASES));
}

/**
 * True when the words are a stop word and NOTHING ELSE but hesitation (`Stop.`, `wait`, `hold on`, `stop stop`, `Stop, uh`, `Stop, er.`, `uh, stop`).
 * A bare "no" is not: it stops the reply but is an answer, so it is still sent. Said over the reply, such a turn is
 * the cut itself: the page has already stopped the reply on it, so it is not also a message. "Stop, use the other file" has
 * more in it, so it is not this.
 */
export function isStopWordOnly(text: string): boolean {
  const words = wordsOf(text);
  let stopped = false;
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? '';
    if (startsPhrase(words, at, STOP_PHRASES)) {
      at += 1;
      stopped = true;
    } else if (startsPhrase(words, at, BACKCHANNEL_PHRASES)) at += 1;
    else if (CUT_ONLY_WORDS.has(word)) stopped = true;
    else if (!BACKCHANNEL_WORDS.has(word) && !FILLERS.has(word)) return false;
  }
  return stopped;
}

/**
 * True when the words are a bare stop whose stop word is "stop" itself (`Stop.`, `Stop!`, `Okay, stop`, `Stop, er.`). Said with nothing
 * playing it is still the person stopping the ferret (its timers and watchers), where `Cancel.` or `Wait.` may answer a question.
 */
export const isStopOnly = (text: string): boolean => isStopWordOnly(text) && wordsOf(text).includes('stop');

/** Real words that stop the SPOKEN reply. */
export const STOP_SPEECH_WORDS = 2;
/** Real words that interrupt the ferret's WORK: the stricter bar, because the ferret redoes what it was stopped in. */
export const INTERRUPT_WORK_WORDS = 3;

/** Whether these interim words are enough to stop the spoken reply. */
export const stopsSpeech = (text: string): boolean => hasStopWord(text) || countRealWords(text) >= STOP_SPEECH_WORDS;

/** Whether these interim words are enough to interrupt the ferret's work. */
export const interruptsWork = (text: string): boolean =>
  hasStopWord(text) || countRealWords(text) >= INTERRUPT_WORK_WORDS;
