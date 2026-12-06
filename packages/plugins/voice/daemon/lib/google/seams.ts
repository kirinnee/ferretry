/**
 * THE SEAMS OF GOOGLE'S WINDOWS. The transcriber listens in 5 s windows that advance 2.5 s at a time and settles the words in
 * slices of about 1.25 s. Each new window decodes from its own start without the words before it, so the slice that begins a
 * window often says again the last word or two of the slice before (`... settlements, Though none but` | `Though the hunter`),
 * sometimes spelled a little differently the second time (`Tincaret` | `Tintaret`), sometimes with one extra word in front
 * of the repeat (`potatoes and fat` | `fruits and fat mutton`). Measured on the 30 clips of the 2026-11 speech comparison, 17 words
 * of 605 were such repeats (see the PR).
 *
 * This module is the one place those joins are made: PURE, over words, and used by every caller that puts slices together
 * (the turn's transcript here; a bench may reuse it). A join drops from the NEW slice the words that repeat the end of what is
 * already there. It never looks inside a slice: a word said twice within one slice is the person's.
 */

/** Words a person says twice in a row on purpose often enough that a repeat of one across a seam is left alone ("that that", "had had"). */
const DOUBLES: ReadonlySet<string> = new Set(['that', 'had', 'very', 'no', 'bye', 'so', 'ha', 'yeah', 'well', 'knock']);

/** A repeat of a word this long (or longer) from among the last words, at the start of the new slice, is a seam repeat too. */
const SPACED_REPEAT_MIN = 5;
const SPACED_REPEAT_REACH = 3;

/** Words a trailing guess is made of: the model, given the silence after the last word, adds one or two of these after a comma. */
const DANGLING: ReadonlySet<string> = new Set(['and', 'the', 'a', 'an', 'but', 'so', 'or', 'no', 'to', 'of', 'then']);

/** How many words of the end of the text a seam repeat can span, and how many words may stand in front of the repeat in the new slice. */
const MAX_REPEAT = 4;
const MAX_LEAD = 1;

const key = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Letters changed, inserted or dropped between two words (an early exit once past `limit`). */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length] ?? limit + 1;
}

/** The same word said twice: equal ignoring case and punctuation, or (for words of 6+ letters) one or two letters apart. */
function same(a: string, b: string): boolean {
  const x = key(a);
  const y = key(b);
  if (x === '' || y === '') return false;
  if (x === y) return true;
  // A number is never "the same" as a nearby number: 100001 and 100002 are two ports, not one word heard twice.
  if (/\p{N}/u.test(x) || /\p{N}/u.test(y)) return false;
  const longest = Math.max(x.length, y.length);
  return longest >= 6 && distance(x, y, 2) <= (longest >= 9 ? 2 : 1);
}

const wordsOf = (text: string): string[] => text.split(/\s+/u).filter(word => word !== '');

/**
 * Joins `next` (a slice) onto `text` (what is settled so far), dropping the words of `next` that say the end of `text` again. Looks
 * for the longest repeat first: the last `n` words of `text` against the first `n` words of `next`, or against the `n` after ONE
 * extra leading word of `next` (only for a repeat of two words or more: one repeated word behind an extra one is too thin).
 * A repeat of one word is dropped unless that word is one people double on purpose.
 */
export function joinSlice(text: string, next: string): string {
  const before = wordsOf(text);
  const after = wordsOf(next);
  if (before.length === 0 || after.length === 0) return [...before, ...after].join(' ');
  for (let n = Math.min(MAX_REPEAT, before.length, after.length); n >= 1; n -= 1) {
    for (let lead = 0; lead <= MAX_LEAD; lead += 1) {
      if (lead > 0 && n < 2) continue;
      if (lead + n > after.length) continue;
      const tail = before.slice(before.length - n);
      if (!tail.every((word, index) => same(word, after[lead + index] ?? ''))) continue;
      if (n === 1 && DOUBLES.has(key(tail[0] ?? ''))) continue;
      // A repeat that is the whole new slice leaves nothing to add.
      return [...before, ...after.slice(lead + n)].join(' ');
    }
  }
  // The window began on a word it had already settled: `... emergence of` | `emergence the lady`, `... none but` | `though the hunter`.
  const first = after[0] ?? '';
  const reach = Math.min(SPACED_REPEAT_REACH, before.length);
  for (let back = 2; back <= reach; back += 1)
    if (
      key(first).length >= SPACED_REPEAT_MIN &&
      !DOUBLES.has(key(first)) &&
      same(before[before.length - back] ?? '', first)
    )
      return [...before, ...after.slice(1)].join(' ');
  return [...before, ...after].join(' ');
}

/**
 * The whole text of a turn without the words the model guessed after the person stopped: it ends the last slice with a comma and
 * one or two small words (`... in sight, no`, `... elaborate system, and the`) that nobody said. Only a trailing comma followed by
 * nothing but those words is cut, and the sentence is closed with a full stop.
 */
export function trimGuess(text: string): string {
  const match = /^(.*\S),\s+((?:\S+\s+)?\S+)\s*$/su.exec(text);
  if (match === null) return text;
  // A guess is never closed: the model leaves it hanging. Words the person said and the model punctuated (`My answer is, no.`) stay.
  if (/[.!?…]["')\]]*$/u.test((match[2] ?? '').trimEnd())) return text;
  const guess = wordsOf(match[2] ?? '');
  if (guess.length === 0 || guess.length > 2 || !guess.every(word => DANGLING.has(key(word)))) return text;
  return `${match[1] ?? ''}.`;
}

/** Slices joined in order, each through {@link joinSlice}. */
export function joinSlices(slices: readonly string[]): string {
  return slices.reduce((text, slice) => joinSlice(text, slice), '');
}
