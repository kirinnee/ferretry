/**
 * THE PRODUCT'S OWN WORDS, REPAIRED IN WHAT THE ENGINE HEARD.
 *
 * Parakeet writes what it knows, and it does not know this product: "daemon" comes back "demon", "Ferretry" "Furry Try" or
 * "Fair tree", "Claude Code" "Cloud Code" or "clock caught". A fixed list of known mishearings, matched as WHOLE words,
 * case-insensitive. Extend by adding rows, never by fuzzing.
 *
 * THE RULE: a wrong rewrite of correct everyday speech is worse than a mishearing left alone ("Can I get a Coke of any size at
 * the terminal?" must never become "a Kokoro any size"). So there are two tiers:
 *  - SURE: an alias that is not an everyday English phrase at all ("furry tri", "cokero", "clod code"): always rewritten.
 *  - NEEDS CONTEXT: every alias that IS an everyday phrase ("furry tries", "fairy tree", "clock caught", "coke of", "demon"):
 *    rewritten only when the same text carries a STRONG product word from the short fixed list below, looked for OUTSIDE the
 *    aliases themselves (an alias's own words never count as its own context). Generic words (terminal, branch, voice, machine,
 *    code, session, test, file) are everyday speech too and do NOT count. A turn with no strong word keeps what was heard.
 * Pure: no clock, no state, same text in, same text out, and applying it twice is the same as once (the context is one yes/no
 * for the whole text and every alias is gone once rewritten; no row's output matches any row).
 */
type Row = readonly [pattern: RegExp, replacement: string];

/** Aliases that are not an everyday English phrase. */
const SURE: readonly Row[] = [
  [/\b(?:furry|ferret|ferry|fairy)[ -]?(?:tri|trie)\b(?!-)/giu, 'Ferretry'],
  [/\b(?:clod|clawed)[ -]code\b|\bclod[ -](?:caught|coat)\b/giu, 'Claude Code'],
  [/\b(?:cokero|cocrow|cocro|cocoro)\b/giu, 'Kokoro'],
];

/** Aliases that are everyday English ("give it a fair try" is in neither list: "fair try" is never rewritten). */
const NEEDS_CONTEXT: readonly Row[] = [
  [
    /\b(?:(?:furry|ferret|fairy|ferry)[ -]?(?:try|tries)|(?:fair|fairy|ferry|furry|ferret)[ -]?(?:tree|tri|trie))\b/giu,
    'Ferretry',
  ],
  [/\bdemons?\b/giu, 'daemon'],
  [/\b(?:cloud|clock|clawed)[ -](?:code|caught|coat)\b/giu, 'Claude Code'],
  [/\bcoke of\b/giu, 'Kokoro'],
];

/** The STRONG words: product or developer vocabulary that everyday speech does not use. Short and fixed on purpose. */
const STRONG_WORD =
  /\b(?:ferrets?|ferretry|claude|codex|daemons?|prs?|pull requests?|commits?|rebase[sd]?|repos?|worktrees?|previews?|typescript|kokoro|parakeet)\b/iu;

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
  return STRONG_WORD.test(outsideAliases) ? rewrite(sure, NEEDS_CONTEXT) : sure;
};
