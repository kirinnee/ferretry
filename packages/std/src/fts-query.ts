/**
 * The words of a search, as an FTS5 `MATCH` expression and as the check a caller makes on text it has masked.
 *
 * A store's full-text index finds CANDIDATES in the stored (raw) text; the caller then reads those candidates' text with
 * secrets masked and keeps only the ones whose MASKED text still holds every word ({@link holdsTerms}). The two halves use
 * one word rule (letters and digits, accents folded, lower case), so a candidate the index returned is judged by the same
 * words that found it, and a search is no way to ask a secret one character at a time.
 */

/** The most words one search uses; the rest are ignored. */
export const MAX_FTS_TERMS = 12;
/** The longest word kept, in characters. */
export const MAX_FTS_TERM_LENGTH = 64;

const WORD = /[\p{L}\p{N}]+/gu;
const MARKS = /\p{M}/gu;

const fold = (text: string): string => text.normalize('NFD').replace(MARKS, '').toLowerCase();

const wordsOf = (text: string): string[] => fold(text).match(WORD) ?? [];

/**
 * One word as both the index's query and the final ranking read it: a plural `s` is taken off ("alerts" is "alert"), but not
 * `ss` ("access") and not a short word ("gas"). A single rule so a candidate the index finds is ranked by the words that found it.
 * `word` is already folded (lower case, accents off).
 */
export const foldPlural = (word: string): string =>
  word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word;

/** The words of a search: letters and digits, folded, at most {@link MAX_FTS_TERMS} of at most {@link MAX_FTS_TERM_LENGTH}. */
export const searchTerms = (text: string): readonly string[] =>
  wordsOf(text)
    .map(word => foldPlural(word.slice(0, MAX_FTS_TERM_LENGTH)))
    .slice(0, MAX_FTS_TERMS);

/**
 * The `MATCH` expression for these words: every word must be there, each as the start of a word (a plural folded off the
 * query finds the plural in the text: "alert" holds "alerts"), so a half-typed word already finds. Every word is quoted (it
 * holds letters and digits only), so no word can be read as an FTS operator. `undefined` for no words: such a search finds
 * nothing and never reaches the index.
 */
export const ftsMatch = (terms: readonly string[]): string | undefined =>
  terms.length === 0 ? undefined : terms.map(term => `"${term}"*`).join(' ');

/**
 * Whether every word is the start of some word of `text`: the index's own rule, judged on the text the reader may read.
 */
export const holdsTerms = (text: string, terms: readonly string[]): boolean => {
  if (terms.length === 0) return false;
  const words = wordsOf(text);
  return terms.every(term => words.some(word => word.startsWith(term)));
};
