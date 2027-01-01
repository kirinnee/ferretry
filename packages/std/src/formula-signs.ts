/**
 * WHICH DOLLAR SIGNS MAKE A FORMULA. A maths text tells `$a + b$` from a price only by the spaces beside the signs and a digit after the second one.
 * Ferrets write of prices, shells and paths all day, and by that rule `$HOME/bin:$PATH`, `kill $$ and echo $$` and `$5 to 10$` are formulas. So a
 * formula in a sentence is one only
 *  - when no letter, digit, underscore or `$` touches it from outside, and no bracket follows it (`$(pwd)`, `${HOME}`): GitHub's rule;
 *  - when no other dollar sign stands inside (`$HOME is set, and $x$`: the second pair is the formula);
 *  - when it is no price: a digit first and a plain word inside;
 *  - when it does not begin with what closes or parts words (`a "$" and a "$"`, `($) or ($)`): those are two signs that are spoken of.
 *
 * It stands here because two must agree on it: Conversation's reader, which draws the formula, and Board's contract, which puts the source beside one in
 * a text somebody says yes to.
 */
const TOUCHES_BEFORE = /[\p{L}\p{N}_$]$/u;
const TOUCHES_AFTER = /^[\p{L}\p{N}_$({]/u;
const ANOTHER = /(?:^|[^\\])\$/u;
const PRICE = /^\d[^\\]*\s\p{L}{2,}\s/u;
/** What ends a word or a bracket, and so begins no formula. */
const CLOSES = /^["'”’»)\]},;:]/u;

/** Whether `tex`, found between two dollar signs with these letters beside them, is a formula and not words. */
export const isFormulaInWords = (before: string, tex: string, after: string): boolean =>
  !TOUCHES_BEFORE.test(before) &&
  !TOUCHES_AFTER.test(after) &&
  !ANOTHER.test(tex) &&
  !PRICE.test(tex) &&
  !CLOSES.test(tex);

const PAIR = /\$(?=[^\s$])((?:\\.|[^\\$\n]){1,2000})(?<=\S)\$/uy;

/** Where the formula that begins at `at` of this line ends; undefined: none does. */
export const formulaEndAt = (line: string, at: number): number | undefined => {
  PAIR.lastIndex = at;
  const [all, tex = ''] = PAIR.exec(line) ?? [];
  if (all === undefined) return undefined;
  const end = at + all.length;
  return isFormulaInWords(line.slice(Math.max(0, at - 2), at), tex, line.slice(end, end + 2)) ? end : undefined;
};
