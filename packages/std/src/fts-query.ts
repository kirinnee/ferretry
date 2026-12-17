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

/** The words of a search: letters and digits, folded, at most {@link MAX_FTS_TERMS} of at most {@link MAX_FTS_TERM_LENGTH}. */
export const searchTerms = (text: string): readonly string[] =>
  wordsOf(text)
    .map(word => word.slice(0, MAX_FTS_TERM_LENGTH))
    .slice(0, MAX_FTS_TERMS);

/**
 * The `MATCH` expression for these words: every word must be there, and the last is a prefix, so a half-typed word
 * already finds. Every word is quoted (it holds letters and digits only), so no word can be read as an FTS operator.
 * `undefined` for no words: such a search finds nothing and never reaches the index.
 */
export const ftsMatch = (terms: readonly string[]): string | undefined =>
  terms.length === 0
    ? undefined
    : terms.map((term, at) => (at === terms.length - 1 ? `"${term}"*` : `"${term}"`)).join(' ');

/**
 * Whether every word is the start of some word of `text`. Looser than the index (it takes a prefix for every word, not only
 * the last), on purpose: it only DROPS candidates the index found, so a looser rule can never hide one.
 */
export const holdsTerms = (text: string, terms: readonly string[]): boolean => {
  if (terms.length === 0) return false;
  const words = wordsOf(text);
  return terms.every(term => words.some(word => word.startsWith(term)));
};
