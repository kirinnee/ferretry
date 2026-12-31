import { ASKED_LINE_WORDS, isAskedLine, type ItemDocument } from '../../../contract/v2/index.ts';

/**
 * THE FIRST TAB OF AN ITEM IS SHORT (owner, 2026-12-27: "at most about 80 words on the first tab"). `now` has about
 * {@link FIRST_TAB_WORDS} words; what the owner looks up stands in a tab. The routes say
 * this under a write a FERRET sent, new or anew: it is stored as written. Never to the owner, nor to a daemon part that raises through the service.
 */
export const FIRST_TAB_WORDS = 80;
/** "About": a few words over are fine, so nobody rewrites an item for one word. */
const LONG_OVER = 90;

const EAST_ASIAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

/**
 * The words a person reads. The owner's own words, quoted with ">", are not counted: they stand exactly as they wrote them. Nor is the line that says what
 * was asked ("You asked ^A3: how fast is A?"), while it is short: it names the question, it is no news. Of a link only its
 * words count, never its address. Chinese and Japanese have no spaces: two letters are about one word.
 */
export function wordsRead(text: string): number {
  const plain = text
    .split(/\r?\n/u)
    .filter(
      line => !/^\s*>/u.test(line) && !(isAskedLine(line) && line.trim().split(/\s+/u).length <= ASKED_LINE_WORDS),
    )
    .join(' ')
    .replace(/\]\([^)\s]*\)/gu, ']');
  const east = plain.match(EAST_ASIAN)?.length ?? 0;
  const spaced = plain
    .replace(EAST_ASIAN, ' ')
    .split(/\s+/u)
    .filter(word => /[\p{L}\p{N}]/u.test(word)).length;
  return spaced + Math.ceil(east / 2);
}

/** The sentence for an item whose first tab is too long; `undefined` when it fits. */
export function firstTabProblem(item: Pick<ItemDocument, 'now'>): string | undefined {
  const total = wordsRead(item.now);
  if (total <= LONG_OVER) return undefined;
  return `now has ${total} words: about ${FIRST_TAB_WORDS} are read well. Keep what they need to answer now, and put the rest in a tab`;
}
