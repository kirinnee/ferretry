/**
 * The words of a search, as an FTS5 `MATCH` expression, and the excerpt a hit shows.
 *
 * ONE MATCHER: a store's full-text index decides what matches. This module hands the index the user's words and nothing more:
 * each word is a run of letters, digits and marks, AS TYPED, with a plural `s` taken off an ASCII word, quoted, as the START of
 * a word (`"alert"*`). It does NOT lower-case, fold accents, recompose scripts or split words by its own rules: SQLite's tokenizer
 * reads the quoted run exactly as it read the stored text (`unicode61 remove_diacritics 2`) and folds the case itself, so what the
 * index holds and what the query asks can never disagree about a word (a Hangul syllable, a decomposed accent, a CJK run, and the
 * scripts whose case JavaScript folds differently from SQLite's tokenizer: Cherokee, Georgian). The plural fold is the one rule this
 * side adds, and it only ever widens a match through the index's own prefix rule ("alerts" asks `"alert"*`, which finds
 * "alert" and "alerts").
 *
 * There is NO second matcher and NO guard on the answer: the index holds MASKED text only (`masked-index.ts`: the vault masks the
 * whole text of a field before it enters the index, and a secret never does), so what the index matches, counts and shows
 * is what a reader may read. Nothing is judged at read time.
 */

/** The most words one search uses; the rest are ignored. */
export const MAX_FTS_TERMS = 12;
/** The longest word kept, in characters. */
export const MAX_FTS_TERM_LENGTH = 64;
/**
 * The shortest word a search uses, in characters. A one-character word has no prefix index (the index keeps prefixes of 2 and 3
 * characters), so it would walk every word that starts with that character inside one statement SQLite cannot stop: on 5,000 prose
 * tasks twelve of them took 110 ms of the 400 ms budget. The app already asks from 2 characters; a shorter word is dropped here, so
 * one statement stays bounded whatever a caller sends.
 */
export const MIN_FTS_TERM_LENGTH = 2;

/** A word: letters, digits and the marks that belong to them. Everything else separates words. */
const WORD = /[\p{L}\p{N}\p{M}]+/gu;

const ASCII_WORD = /^\p{ASCII}+$/u;

/**
 * One word as the index's query reads it: a plural `s` is taken off an ASCII word ("alerts" is "alert", "ALERTS" is "ALERT"), but
 * not `ss` ("access") and not a short word ("gas"). The case is judged here only to recognise the suffix: the word comes back
 * as it was given, and a word of any other script is never touched.
 */
export const foldPlural = (word: string): string =>
  ASCII_WORD.test(word) && word.length > 3 && /s$/iu.test(word) && !/ss$/iu.test(word) ? word.slice(0, -1) : word;

/**
 * The words of a search, as typed: each at least {@link MIN_FTS_TERM_LENGTH} and at most {@link MAX_FTS_TERM_LENGTH} characters
 * (a shorter word is dropped), at most {@link MAX_FTS_TERMS} of them, plural folded.
 */
export const searchTerms = (text: string): readonly string[] =>
  (text.match(WORD) ?? [])
    .filter(word => [...word].length >= MIN_FTS_TERM_LENGTH)
    .map(word => foldPlural(word.slice(0, MAX_FTS_TERM_LENGTH)))
    .slice(0, MAX_FTS_TERMS);

/**
 * The `MATCH` expression for these words: every word must be there, each as the start of a word, so a half-typed word already
 * finds. Every word is quoted (it holds letters, digits and marks only), so no word can be read as an FTS operator.
 * `columns` limits the match to those columns (`{title body}: (...)`). `undefined` for no words: such a search finds nothing and
 * never reaches the index.
 */
export const ftsMatch = (terms: readonly string[], columns?: readonly string[]): string | undefined => {
  if (terms.length === 0) return undefined;
  const words = terms.map(term => `"${term}"*`).join(' ');
  return columns === undefined ? words : `{${columns.join(' ')}}: (${words})`;
};

/** The most tokens of an excerpt (SQLite's own limit is 64). */
export const EXCERPT_TOKENS = 32;
/** The longest excerpt a hit carries, in characters. */
export const EXCERPT_CHARS = 300;
/** How many characters of an excerpt come before the first word that matched. */
export const EXCERPT_LEAD = 100;

/**
 * SQL for an EXCERPT of one indexed column of a row the statement MATCHed: the stretch of the (already masked) indexed text around the
 * first word that matched, at most {@link EXCERPT_CHARS} long, with {@link EXCERPT_LEAD} characters before it. SQLite cuts the fragment by
 * TOKENS, and one token can be longer than any bound (an inline image, a hash, a run of CJK), so the fragment is cut again around the
 * matched word, found by SQLite's OWN marker (`char(1)` before it, `char(2)` after): the index never holds a control character
 * (`maskForIndex` writes each as a space), so the marker cannot be a character of the text. A column in which no word matched has no
 * marker and answers EMPTY, so a non-empty excerpt says which column matched, from the one matcher. It reads the index and never the
 * stored text, so a cut can never land inside a secret: the index holds only text the vault already masked. Valid only in a statement
 * that names the table's `MATCH`.
 *
 * `index` is the column's position in the FTS5 table (the first column is 0).
 */
export const excerptSql = (table: string, index: number): string => {
  const fragment = `snippet(${table}, ${String(index)}, char(1), char(2), '…', ${String(EXCERPT_TOKENS)})`;
  return `CASE WHEN instr(${fragment}, char(1)) = 0 THEN '' ELSE replace(replace(substr(${fragment}, max(1, instr(${fragment}, char(1)) - ${String(EXCERPT_LEAD)}), ${String(EXCERPT_CHARS)}), char(1), ''), char(2), '') END`;
};
