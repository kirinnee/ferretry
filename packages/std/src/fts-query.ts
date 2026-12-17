/**
 * The words of a search, as an FTS5 `MATCH` expression, and the guard a caller makes on text the vault changed.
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
 * {@link holdsTerms} is NOT a second matcher: it is the secret guard. A hit is found on the STORED text; when the vault then
 * changes that text (masks a secret) the hit must not tell that a secret held the word, so it is kept only while the MASKED text
 * still holds every word. It runs on text the vault changed and nowhere else; it can only remove a hit, never add one.
 */

/** The most words one search uses; the rest are ignored. */
export const MAX_FTS_TERMS = 12;
/** The longest word kept, in characters. */
export const MAX_FTS_TERM_LENGTH = 64;

/** A word: letters, digits and the marks that belong to them. Everything else separates words. */
const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const MARKS = /\p{M}/gu;

/** A word as the guard compares it: accents off, scripts recomposed, lower case. */
const guardFold = (text: string): string => text.normalize('NFD').replace(MARKS, '').normalize('NFC').toLowerCase();

const ASCII_WORD = /^\p{ASCII}+$/u;

/**
 * One word as the index's query reads it: a plural `s` is taken off an ASCII word ("alerts" is "alert", "ALERTS" is "ALERT"), but
 * not `ss` ("access") and not a short word ("gas"). The case is judged here only to recognise the suffix: the word comes back
 * as it was given, and a word of any other script is never touched.
 */
export const foldPlural = (word: string): string =>
  ASCII_WORD.test(word) && word.length > 3 && /s$/iu.test(word) && !/ss$/iu.test(word) ? word.slice(0, -1) : word;

/** The words of a search, as typed: at most {@link MAX_FTS_TERMS}, each at most {@link MAX_FTS_TERM_LENGTH} characters, plural folded. */
export const searchTerms = (text: string): readonly string[] =>
  (text.match(WORD) ?? []).map(word => foldPlural(word.slice(0, MAX_FTS_TERM_LENGTH))).slice(0, MAX_FTS_TERMS);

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

/**
 * Whether every word is the start of some word of `text`: the secret guard, judged on the text the reader may read (see the
 * module comment). `false` for no words.
 */
export const holdsTerms = (text: string, terms: readonly string[]): boolean => {
  if (terms.length === 0) return false;
  const words = (guardFold(text).match(WORD) ?? []).map(word => guardFold(word));
  return terms.every(term => {
    const folded = guardFold(term);
    return words.some(word => word.startsWith(folded));
  });
};

/** An indexed column is read whole up to this many characters; longer text is read as its head and the excerpt the words sit in. */
export const EXCERPT_HOLDS = 4_000;
/** The characters of the start of a long text a search reads. */
export const EXCERPT_HEAD = 1_000;
/** The words of context FTS5 puts in the excerpt (its own limit is 64). */
export const EXCERPT_TOKENS = 48;

/**
 * SQL for the text of one indexed column as a SEARCH reads it, so an index can hold the text WHOLE while a read of its candidates
 * stays small: the text itself when it is short, else its first {@link EXCERPT_HEAD} characters and the excerpt of
 * {@link EXCERPT_TOKENS} words round the match (FTS5's own `snippet`), so a word far into a long text is still shown, and judged,
 * where it stands. The read of a candidate is bounded by this; what the index MATCHES is not clipped by anything.
 *
 * `table` is the FTS5 table, `column` and `index` the column's name and position in it, `rowid` an SQL expression for the row. The
 * expression holds ONE `?`: the `MATCH` expression of the search, the one the index was asked with.
 */
export const excerptSql = (table: string, column: string, index: number, rowid: string): string =>
  `(SELECT CASE WHEN length(f.${column}) <= ${String(EXCERPT_HOLDS)} THEN f.${column}
      ELSE substr(f.${column}, 1, ${String(EXCERPT_HEAD)}) || ' … ' || coalesce((SELECT snippet(${table}, ${String(index)}, '', '', ' … ', ${String(EXCERPT_TOKENS)}) FROM ${table} WHERE ${table} MATCH ? AND rowid = f.rowid), '') END
     FROM ${table} f WHERE f.rowid = ${rowid})`;
