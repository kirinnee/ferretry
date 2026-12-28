import { type ItemDocument, NOT_NEEDED } from '../../../contract/v2/index.ts';

/**
 * THE FIRST TAB OF AN ITEM IS SHORT (owner, 2026-12-27: "at most about 80 words on the first tab"). It holds four parts, and together they have
 * about {@link FIRST_TAB_WORDS} words; what the owner looks up stands in a tab. The routes ask this for a write a FERRET sends, new or anew: never
 * for the owner, nor for a daemon part that raises through the service. An item stored before keeps every word and is answered as ever.
 */
export const FIRST_TAB_WORDS = 80;
/** "About": a few words over are let through, so nobody rewrites an item for one word. */
const REFUSED_OVER = 90;

/** In the order the page draws them. */
const PARTS = ['context', 'about', 'where', 'need'] as const;

const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/**
 * The words a person reads. The owner's own words, quoted with ">", are not counted: they stand exactly as they wrote them. Of a link only its
 * words count, never its address. Chinese and Japanese have no spaces: two letters are about one word.
 */
export function wordsRead(text: string): number {
  const plain = text
    .split(/\r?\n/u)
    .filter(line => !/^\s*>/u.test(line))
    .join(' ')
    .replace(/\]\([^)\s]*\)/gu, ']');
  const east = plain.match(EAST_ASIAN)?.length ?? 0;
  const spaced = plain
    .replace(EAST_ASIAN, ' ')
    .split(/\s+/u)
    .filter(word => /[\p{L}\p{N}]/u.test(word)).length;
  return spaced + Math.ceil(east / 2);
}

/** The sentence for an item whose first tab is too long, with the words of each part; `undefined` when it fits. */
export function firstTabProblem(item: Pick<ItemDocument, (typeof PARTS)[number]>): string | undefined {
  const counted = PARTS.flatMap(name => {
    const text = item[name];
    const words = text === undefined || text === NOT_NEEDED ? 0 : wordsRead(text);
    return words === 0 ? [] : [{ name, words }];
  });
  const total = counted.reduce((sum, part) => sum + part.words, 0);
  if (total <= REFUSED_OVER) return undefined;
  const parts = counted.map(part => `${part.name} ${part.words}`).join(', ');
  return `the first tab has ${total} words (${parts}) and holds about ${FIRST_TAB_WORDS}: keep what they need to answer now, put the rest in a tab, and leave out about or where (${NOT_NEEDED}) when the question is clear without it`;
}
