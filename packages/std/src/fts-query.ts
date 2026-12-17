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

/** An indexed column travels with a candidate whole up to this many characters; a longer one does not travel at all (see {@link longSql}). */
export const HELD_CHARS = 4_000;

/**
 * SQL for the text of one indexed column as a search READS a candidate: the text itself when it is short, else nothing. A long text
 * is never cut by the store: a cut piece can hold half of a secret that the vault can only mask whole, so a long text is read WHOLE,
 * for the page of an answer only, and masked before anything is cut from it (the search's second read, {@link wholeSql}). What the
 * index MATCHES is not limited by any of this.
 *
 * `table` is the FTS5 table, `column` the column's name and `rowid` an SQL expression for the row.
 */
export const heldSql = (table: string, column: string, rowid: string): string =>
  `(SELECT CASE WHEN length(f.${column}) <= ${String(HELD_CHARS)} THEN f.${column} ELSE '' END FROM ${table} f WHERE f.rowid = ${rowid})`;

/** SQL for 1 when any of these columns of the row is longer than {@link HELD_CHARS} (so {@link heldSql} gave nothing for it), else 0. */
export const longSql = (table: string, columns: readonly string[], rowid: string): string =>
  `(SELECT CASE WHEN ${columns.map(column => `length(f.${column}) > ${String(HELD_CHARS)}`).join(' OR ')} THEN 1 ELSE 0 END FROM ${table} f WHERE f.rowid = ${rowid})`;

/** SQL for the text of one indexed column WHOLE: only for the few rows of an answer's page, bounded by the field's own limit in the contract. */
export const wholeSql = (table: string, column: string, rowid: string): string =>
  `(SELECT f.${column} FROM ${table} f WHERE f.rowid = ${rowid})`;
