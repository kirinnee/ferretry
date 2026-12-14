/**
 * THE PRODUCT'S OWN WORDS, REPAIRED IN WHAT THE ENGINE HEARD.
 *
 * Parakeet writes what it knows, and it does not know this product: "daemon" comes back "demon", "Ferretry" "Furry Try" or
 * "Fair tree", "Claude Code" "Cloud Code" or "clock caught". A fixed list of known mishearings, matched as WHOLE words,
 * case-insensitive. Extend by adding rows, never by fuzzing.
 *
 * THE RULE: a wrong rewrite of a correct sentence is worse than a mishearing left alone ("The clock caught my eye." must never
 * become "The Claude Code my eye."). So there are two tiers:
 *  - SURE: an alias that is not ordinary English ("furry try", "cokero", "clawed code"): always rewritten.
 *  - NEEDS CONTEXT: an alias that IS ordinary English ("ferry tries", "fair tree", "clock caught", "coke of", "demon"):
 *    rewritten only when the same text carries a product word (ferret, voice, daemon, branch, Claude, session, ...), looked for
 *    OUTSIDE the aliases themselves. A turn with no product word keeps what was heard; the miss costs one wrong word, the
 *    wrong rewrite would cost a correct sentence.
 * Pure: no clock, no state, same text in, same text out, and applying it twice is the same as once (the context is one yes/no
 * for the whole text and every alias is gone once rewritten; no row's output matches any row).
 */
type Row = readonly [pattern: RegExp, replacement: string];

/** Aliases that are not ordinary English. */
const SURE: readonly Row[] = [
  [/\b(?:furry|ferret)[ -]?(?:try|tries|trie|tri)\b/giu, 'Ferretry'],
  [/\b(?:clod|clawed)[ -](?:code|caught|coat)\b/giu, 'Claude Code'],
  [/\b(?:cokero|cocrow|cocro|cocoro)\b/giu, 'Kokoro'],
];

/** Aliases that are ordinary English ("give it a fair try" is not in either list: "fair try" is never rewritten). */
const NEEDS_CONTEXT: readonly Row[] = [
  [/\b(?:(?:fairy|ferry)[ -]?(?:try|tries|trie)|(?:fair|fairy|ferry|furry|ferret)[ -]?(?:tree|tri))\b/giu, 'Ferretry'],
  [/\bdemons?\b/giu, 'daemon'],
  [/\b(?:cloud|clock)[ -](?:code|caught|coat)\b/giu, 'Claude Code'],
  [/\bcoke of\b/giu, 'Kokoro'],
];

const PRODUCT_WORD =
  /\b(?:ferrets?|ferretry|voice|daemons?|preview|prs?|pull request|branch|commit|code|claude|codex|sessions?|terminals?|machine|version|release|server|deploy|logs?|repo)\b/iu;

const startsUpper = (word: string): boolean => /^\p{Lu}/u.test(word);
const capitalised = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const rewrite = (text: string, rows: readonly Row[]): string =>
  rows.reduce(
    (out, [pattern, replacement]) =>
      out.replace(pattern, match => {
        const word = /^demons$/iu.test(match) ? 'daemons' : replacement;
        return startsUpper(match) ? capitalised(word) : word;
      }),
    text,
  );

/** The text with every known mishearing of this product's words put right; a sentence's own capital and a plural are kept. */
export const applyGlossary = (text: string): string => {
  const sure = rewrite(text, SURE);
  const outsideAliases = NEEDS_CONTEXT.reduce((out, [pattern]) => out.replace(pattern, ' '), sure);
  return PRODUCT_WORD.test(outsideAliases) ? rewrite(sure, NEEDS_CONTEXT) : sure;
};
