/**
 * WHAT IS COUNTED IN THE TEXT, before the browser reads it: for every new attribute a parser looks at all the others of the tag, so a tag of
 * forty thousand holds it for minutes, and nothing can end it. `attributesOf` reads a tag as the HTML standard does (its "tokenizer").
 */
const OPENS = /<\/?[a-z]/giu;
const BLANK = /[\t\n\f\r /]/u;
/** What ends the name of an attribute; the first sign of a name may be anything, `=` too. */
const NAME_ENDS = /[\t\n\f\r />=]/gu;
const VALUE_ENDS = /[\t\n\f\r >]/gu;

const next = (html: string, sign: RegExp, from: number): number => {
  sign.lastIndex = from;
  return sign.exec(html)?.index ?? html.length;
};

/** How many attributes the tag has that opens at `from`, counted up to `most` + 1; and where the reading ended. */
const attributesOf = (html: string, from: number, most: number): readonly [many: number, end: number] => {
  let many = 0;
  // The name of the tag goes to the first blank, `/` or `>`; an `=` belongs to it, and is counted here once too often.
  let at = next(html, NAME_ENDS, from + 1 + Number(html[from + 1] === '/'));
  while (at < html.length && many <= most) {
    while (BLANK.test(html[at] ?? '')) at += 1;
    if (at >= html.length || html[at] === '>') break;
    many += 1;
    at = next(html, NAME_ENDS, at + 1);
    let after = at;
    while (after < html.length && /[\t\n\f\r ]/u.test(html[after] ?? '')) after += 1;
    if (html[after] !== '=') continue;
    at = after + 1;
    while (at < html.length && /[\t\n\f\r ]/u.test(html[at] ?? '')) at += 1;
    const quote = html[at];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, at + 1);
      at = close === -1 ? html.length : close + 1;
    } else at = next(html, VALUE_ENDS, at);
  }
  return [many, at];
};

/**
 * Has any tag more than `most` attributes? Every place that could open a tag is read, also one inside a quote or a comment: which of them
 * the browser takes for a tag is not guessed. A text that makes this read it more than eight times over counts as one that has.
 */
export const crowded = (html: string, most: number): boolean => {
  let left = 8 * html.length + 1_000;
  for (const { index } of html.matchAll(OPENS)) {
    const [many, end] = attributesOf(html, index, most);
    left -= end - index;
    if (many > most || left < 0) return true;
  }
  return false;
};
