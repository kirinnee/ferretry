/**
 * WHICH DOLLAR SIGNS MAKE A FORMULA. Durian reads `$a + b$` and `$$ … $$` by the rule of a maths text: only the spaces beside the signs and a digit
 * after the second one tell a formula from a price. Ferrets write of prices, shells and paths all day, and by that rule `$HOME/bin:$PATH`, `kill $$ and
 * echo $$` and `$5 to 10$` are formulas. So the list of Durian's inline parts (`vite-durian.ts`) holds its reader behind this one, for every text and
 * every part at once, and a formula is one only
 *  - when no letter, digit, underscore or `$` touches it from outside, and no bracket follows it (`$(pwd)`, `${HOME}`): GitHub's rule;
 *  - when no other dollar sign stands inside (`$HOME is set, and $x$`: the second pair is the formula);
 *  - when it is no price: a digit first and a plain word inside;
 *  - when it does not begin with what closes or parts words (`a "$" and a "$"`, `($) or ($)`): those are two signs that are spoken of;
 *  - with two signs, when it stands on lines of its own;
 *  - when it can be read: one that cannot stays as written, and the check says why.
 * What is refused here is words, its Markdown included.
 */

/** What a reader of marks answers, as far as this rule looks at it (Durian's `InlineRaw`). */
interface Mark {
  readonly end: number;
  readonly data?: { readonly tex: string; readonly display: boolean; readonly error?: string };
  readonly problem?: string;
  readonly level?: 'error' | 'warn';
}
type Match<Rest extends readonly unknown[]> = (src: string, pos: number, max: number, ...rest: Rest) => Mark | null;
interface Reader<Rest extends readonly unknown[]> {
  readonly raw?: { readonly chars: string; readonly match: Match<Rest> };
}

const TOUCHES_BEFORE = /[\p{L}\p{N}_$]$/u;
const TOUCHES_AFTER = /^[\p{L}\p{N}_$({]/u;
const ANOTHER = /(?:^|[^\\])\$/u;
const PRICE = /^\d[^\\]*\s\p{L}{2,}\s/u;
/** What ends a word or a bracket, and so begins no formula. */
const CLOSES = /^["'”’»)\]},;:]/u;
/** What may stand before a formula on its first line: the marks of a list or a quote. */
const LINE_BEGINS = /(?:^|\n)[\s>*+-]*(?:\d{1,9}[.)]\s+)?$/u;
const LINE_ENDS = /^[.,;:]?[^\S\n]*(?:\n|$)/u;
/** How far a line is looked at on either side: a formula further in is not on a line of its own. */
const NEAR = 40;

function isFormula(src: string, pos: number, max: number, { end, data }: Mark): boolean {
  const before = src.slice(Math.max(0, pos - NEAR), pos);
  const after = src.slice(end, Math.min(max, end + NEAR));
  if (data?.display === true) return LINE_BEGINS.test(before) && LINE_ENDS.test(after);
  const tex = data?.tex ?? '';
  return (
    !TOUCHES_BEFORE.test(before) &&
    !TOUCHES_AFTER.test(after) &&
    !ANOTHER.test(tex) &&
    !PRICE.test(tex) &&
    !CLOSES.test(tex)
  );
}

/** Durian's reader of formulas, `part`, held to the rule above. */
export function onlyFormulas<Rest extends readonly unknown[], Part extends Reader<Rest>>(
  part: Part & Reader<Rest>,
): Part {
  const { raw } = part;
  if (raw === undefined) return part;
  const match: Match<Rest> = (src, pos, max, ...rest) => {
    const mark = raw.match(src, pos, max, ...rest);
    // Two prices in one text: Durian says so once. They are words here, and nothing to tell a ferret.
    if (mark === null || mark.data === undefined) return mark?.level === 'warn' ? null : mark;
    if (!isFormula(src, pos, max, mark)) return null;
    return mark.data.error === undefined
      ? mark
      : { end: mark.end, problem: mark.problem ?? mark.data.error, level: mark.level ?? 'error' };
  };
  return { ...part, raw: { ...raw, match } };
}
