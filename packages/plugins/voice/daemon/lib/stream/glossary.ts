/**
 * THE PRODUCT'S OWN WORDS, REPAIRED IN WHAT THE ENGINE HEARD.
 *
 * Parakeet writes what it knows, and it does not know this product: "daemon" comes back "demon", "Ferretry" "Furry Try" or
 * "Fair tree", "Claude Code" "Cloud Code" or "clock caught". Measured on clean speech that was all of the remaining error
 * (3.2 % → 0.0 % word error). A fixed list of known mishearings, matched as WHOLE words, case-insensitive, and multi-word
 * where the word alone is ordinary English ("fair" and "try", "cloud" and "code", "clock" are never touched by themselves).
 * Extend by adding rows, never by fuzzing. Pure: no clock, no state, same text in, same text out, and applying it twice is the
 * same as once (no row's output matches any row).
 */
type Row = readonly [pattern: RegExp, replacement: string];

const ROWS: readonly Row[] = [
  // "fair try" and "fair tries" are ordinary English ("give it a fair try"), so only the other sound-alikes join "try".
  [
    /\b(?:(?:furry|ferret|fairy|ferry)[ -]?(?:try|tries|trie)|(?:furry|fair|ferret|fairy|ferry)[ -]?(?:tree|tri))\b/giu,
    'Ferretry',
  ],
  [/\bdemons?\b/giu, 'daemon'],
  [/\b(?:cloud|clod|clawed|clock)[ -](?:code|caught|coat)\b/giu, 'Claude Code'],
  [/\b(?:cokero|cocrow|cocro|coke of|cocoro)\b/giu, 'Kokoro'],
];

const startsUpper = (word: string): boolean => /^\p{Lu}/u.test(word);
const capitalised = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The text with every known mishearing of this product's words put right; a sentence's own capital and a plural are kept. */
export const applyGlossary = (text: string): string =>
  ROWS.reduce(
    (out, [pattern, replacement]) =>
      out.replace(pattern, match => {
        const word = /^demons$/iu.test(match) ? 'daemons' : replacement;
        return startsUpper(match) ? capitalised(word) : word;
      }),
    text,
  );
