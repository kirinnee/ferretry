/**
 * WHEN HEARD WORDS ARE ONLY THE REPLY COMING BACK (voice echo fix). The phone's microphone can pick up the machine's own voice
 * (a loud speaker defeats the browser's echo canceller now and then), and speech recognition turns it into words. Both ends know
 * the reply's text, so both ask this one question and agree: the page does not stop the reply or the ferret's work on such words,
 * and the machine does not send them as the person's message.
 *
 * LOSING THE PERSON'S WORDS IS WORSE THAN AN OCCASIONAL ECHO, so every rule leans towards "a person":
 *
 *   - The heard words are read like every other voice rule reads them (`wordsOf`), minus hesitation fillers.
 *   - A stop word or phrase ("stop", "hold on", "wait", "no", …) is never an echo, whatever the reply said: it reaches barge-in.
 *   - One heard word is never an echo: a standalone command or answer ("Continue", "Yes") must always get through.
 *   - Two or more are an echo only when EVERY one of them is a word of one run of the reply, in order. The run may skip up to
 *     {@link WINDOW_SLACK} reply words (recognition drops a word now and then), but no heard word may be left over: a changed
 *     value ("production" over "staging"), a negation ("don't") or any word of the person's own makes it a person.
 *   - Two words are the same only when identical, or when recognition could plausibly have slipped between them: both at least
 *     four letters, letters only, the same first letter, and one letter apart ("cedar"/"ceder"). Number words never slip.
 *
 * Pure and total. The words of the reply are given already read by {@link wordsOf}; the caller keeps the window of them (the reply
 * heard in the last {@link ECHO_TAIL_MS}, at most {@link ECHO_WORDS_KEPT} words).
 */
import { hasStopWord, wordsOf } from './backchannel.ts';

/** How long after the reply's last sound its words still count as heard (reverb, the canceller's tail). */
export const ECHO_TAIL_MS = 2_000;
/** The most reply words remembered. */
export const ECHO_WORDS_KEPT = 120;

/** What recognition writes for a hesitation; it is neither echo nor not-echo. */
const FILLERS: ReadonlySet<string> = new Set(['uh', 'um', 'er', 'mm']);
/** Words shorter than this are equal only when identical. */
const FUZZY_MIN = 4;
/** Reply words a run may skip between heard words: recognition drops a word now and then. */
const WINDOW_SLACK = 2;
/** A changed number is a changed value, never a recognition slip. */
const NUMBER_WORDS: ReadonlySet<string> = new Set(
  (
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen ' +
    'nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion first second third fourth ' +
    'fifth sixth seventh eighth ninth tenth'
  ).split(' '),
);
const LETTERS = /^\p{L}+$/u;

/** Whether two different words are at most one letter apart (one substitution, insertion or deletion). */
function oneApart(first: string, second: string): boolean {
  const [short, long] = first.length <= second.length ? [first, second] : [second, first];
  if (long.length - short.length > 1) return false;
  let at = 0;
  while (at < short.length && short[at] === long[at]) at += 1;
  // Past the first difference the rest must line up: shifted by one (insertion) or not (substitution).
  return short.length === long.length
    ? short.slice(at + 1) === long.slice(at + 1)
    : short.slice(at) === long.slice(at + 1);
}

/** Two words are the same word: identical, or one plausible recognition slip apart. */
function sameWord(heard: string, spoken: string): boolean {
  if (heard === spoken) return true;
  if (Math.min(heard.length, spoken.length) < FUZZY_MIN || heard[0] !== spoken[0]) return false;
  if (!LETTERS.test(heard) || !LETTERS.test(spoken) || NUMBER_WORDS.has(heard) || NUMBER_WORDS.has(spoken))
    return false;
  return oneApart(heard, spoken);
}

/** Whether every heard word lies, in order, in the reply run that starts at `from` (its first word is the run's first). */
function runFrom(words: readonly string[], reply: readonly string[], from: number): boolean {
  const end = Math.min(reply.length, from + words.length + WINDOW_SLACK);
  let at = 1;
  // Taking the earliest match each time is optimal for "is it a subsequence", whatever the match rule is.
  for (let to = from + 1; to < end && at < words.length; to += 1)
    if (sameWord(words[at] ?? '', reply[to] ?? '')) at += 1;
  return at === words.length;
}

/** Whether `heard` (a turn's words, as the machine wrote them) is only the reply's own `spoken` words coming back. */
export function isEchoOf(heard: string, spoken: readonly string[]): boolean {
  const words = wordsOf(heard).filter(word => !FILLERS.has(word));
  // One word is a command or an answer; more than the reply could hold is a person.
  if (words.length < 2 || words.length > ECHO_WORDS_KEPT) return false;
  // A stop word or phrase always reaches barge-in, even when the reply said it too.
  if (hasStopWord(heard)) return false;
  const reply = spoken.length > ECHO_WORDS_KEPT ? spoken.slice(spoken.length - ECHO_WORDS_KEPT) : spoken;
  const first = words[0] ?? '';
  for (let from = 0; from < reply.length; from += 1)
    if (sameWord(first, reply[from] ?? '') && runFrom(words, reply, from)) return true;
  return false;
}
