/**
 * WHEN HEARD WORDS ARE ONLY THE REPLY COMING BACK (voice echo fix). The phone's microphone can pick up the machine's own voice
 * (a loud speaker defeats the browser's echo canceller now and then), and speech recognition turns it into words. Both ends know
 * the reply's text, so both ask this one question and agree: the page does not stop the reply or the ferret's work on such words,
 * and the machine does not send them as the person's message.
 *
 * Pure and total. The words of the reply are given already read by {@link wordsOf}; the caller keeps the window of them (the reply
 * heard in the last {@link ECHO_TAIL_MS}, at most {@link ECHO_WORDS_KEPT} words).
 *
 *   - The heard words are read like every other voice rule reads them (`wordsOf`), minus fillers.
 *   - A real "stop" always works: a stop word the reply did not say is a person.
 *   - One heard word is an echo only when it is long enough to be no answer and the reply said it.
 *   - Two or more are an echo when they are, within a fuzzy word match, essentially a run of the reply: some stretch of the reply
 *     just longer than the heard words shares a subsequence with them of three quarters of their length. So a revision that adds
 *     real words of its own stops being an echo once those words pass a quarter.
 *
 * It allocates nothing per word: its working rows are module scratch, which is safe because it never yields.
 */
import { hasStopWord, wordsOf } from './backchannel.ts';

/** How long after the reply's last sound its words still count as heard (reverb, the canceller's tail). */
export const ECHO_TAIL_MS = 2_000;
/** The most reply words remembered. */
export const ECHO_WORDS_KEPT = 120;

/** What recognition writes for a hesitation; it is neither echo nor not-echo. */
const FILLERS: ReadonlySet<string> = new Set(['uh', 'um', 'er', 'mm']);
/** A single heard word this short is an answer or a noise, never an echo. */
const LONE_WORD_MIN = 5;
/** Words this short are equal only when identical; these are the edit distances allowed above them. */
const FUZZY_ONE_MIN = 4;
const FUZZY_TWO_MIN = 7;
/** Words longer than this are compared by equality only (the scratch rows hold this many letters). */
const WORD_MAX = 32;
/** Extra reply words a window holds beyond the heard words, so a recognition slip or an inserted word does not break a run. */
const WINDOW_SLACK = 2;
/** The share of the heard words that must lie in a run of the reply. */
const RUN_SHARE = 0.75;

const rowA = new Int32Array(WORD_MAX + 1);
const rowB = new Int32Array(WORD_MAX + 1);
/** `match[h × stride + s]`: heard word `h` equals reply word `s`. */
const MATRIX_SIDE = ECHO_WORDS_KEPT + WINDOW_SLACK;
const match = new Uint8Array(ECHO_WORDS_KEPT * MATRIX_SIDE);
const lcsPrev = new Int32Array(MATRIX_SIDE + 1);
const lcsNext = new Int32Array(MATRIX_SIDE + 1);

/** Whether the edit distance of two words is at most `limit` (1 or 2), by a banded-free rolling row: words are short. */
function within(first: string, second: string, limit: number): boolean {
  const lengthA = first.length;
  const lengthB = second.length;
  if (Math.abs(lengthA - lengthB) > limit) return false;
  let previous = rowA;
  let current = rowB;
  for (let column = 0; column <= lengthB; column += 1) previous[column] = column;
  for (let row = 1; row <= lengthA; row += 1) {
    current[0] = row;
    let best = row;
    for (let column = 1; column <= lengthB; column += 1) {
      const cost = first.charCodeAt(row - 1) === second.charCodeAt(column - 1) ? 0 : 1;
      const value = Math.min(
        (previous[column] ?? 0) + 1,
        (current[column - 1] ?? 0) + 1,
        (previous[column - 1] ?? 0) + cost,
      );
      current[column] = value;
      if (value < best) best = value;
    }
    if (best > limit) return false;
    const swap = previous;
    previous = current;
    current = swap;
  }
  return (previous[lengthB] ?? limit + 1) <= limit;
}

/** Two words are the same word: identical, or close enough that speech recognition could have slipped between them. */
function sameWord(first: string, second: string): boolean {
  if (first === second) return true;
  const shortest = Math.min(first.length, second.length);
  if (shortest < FUZZY_ONE_MIN || Math.max(first.length, second.length) > WORD_MAX) return false;
  return within(first, second, shortest >= FUZZY_TWO_MIN ? 2 : 1);
}

/** The heard words, written into `into` without fillers; how many there are. */
function heardWords(text: string, into: string[]): number {
  let count = 0;
  for (const word of wordsOf(text)) {
    if (FILLERS.has(word)) continue;
    into[count] = word;
    count += 1;
  }
  return count;
}

/** The longest common subsequence of heard words `[0, count)` and reply words `[from, to)`, over the precomputed matches. */
function commonRun(count: number, from: number, to: number): number {
  const width = to - from;
  lcsPrev.fill(0, 0, width + 1);
  for (let heard = 0; heard < count; heard += 1) {
    lcsNext[0] = 0;
    for (let spoken = 0; spoken < width; spoken += 1) {
      lcsNext[spoken + 1] =
        match[heard * MATRIX_SIDE + from + spoken] === 1
          ? (lcsPrev[spoken] ?? 0) + 1
          : Math.max(lcsPrev[spoken + 1] ?? 0, lcsNext[spoken] ?? 0);
    }
    lcsPrev.set(lcsNext.subarray(0, width + 1));
  }
  return lcsPrev[width] ?? 0;
}

/** Whether `heard` (a turn's words, as the machine wrote them) is only the reply's own `spoken` words coming back. */
export function isEchoOf(heard: string, spoken: readonly string[]): boolean {
  const words: string[] = [];
  const count = heardWords(heard, words);
  const length = Math.min(spoken.length, ECHO_WORDS_KEPT);
  // No words (the backchannel and no-words rules own that), or nothing was said, or more than the reply could hold.
  if (count === 0 || length === 0 || count > ECHO_WORDS_KEPT) return false;
  const reply = spoken.length > length ? spoken.slice(spoken.length - length) : spoken;
  // A stop word the reply did not say is a person, and a real "stop" always works.
  if (hasStopWord(heard) && !hasStopWord(reply.join(' '))) return false;
  if (count === 1) {
    const word = words[0] ?? '';
    if (word.length < LONE_WORD_MIN || word === 'yes' || word === 'no' || hasStopWord(word)) return false;
    return reply.some(each => sameWord(word, each));
  }
  for (let at = 0; at < count; at += 1)
    for (let to = 0; to < length; to += 1)
      match[at * MATRIX_SIDE + to] = sameWord(words[at] ?? '', reply[to] ?? '') ? 1 : 0;
  const need = Math.ceil(RUN_SHARE * count);
  const window = count + WINDOW_SLACK;
  for (let from = 0; from < length; from += 1) {
    const to = Math.min(length, from + window);
    if (to - from < need) break;
    if (commonRun(count, from, to) >= need) return true;
  }
  return false;
}
