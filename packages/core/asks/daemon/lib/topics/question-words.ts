/**
 * WHETHER THE OWNER'S WORDS ASK SOMETHING BACK (the owner: "we can always say what we want to do instead"; "any feedback will be handed to the ferret, the
 * ferret decides"). Words sent with no press and no form answer an item; words that hold a QUESTION do not end it: the item stays open and waits on its
 * ferret, who answers on it (`asked-back.ts`). ONE function decides, in the daemon, so every door agrees.
 *
 * A question is a question mark that ends a sentence: followed by a space, the end, or a closing quote or bracket, and preceded by a letter or a number.
 * Code (fenced or inline), quoted lines (`> …`), links and addresses are left out first, so `?x=1` in an address and a question in a pasted error are
 * not his. In doubt it is no question: the words answer the item, as they always did.
 */

const FENCED = /```[\s\S]*?(?:```|$)/gu;
const INLINE_CODE = /`[^`\n]*`/gu;
const QUOTED_LINE = /^[ \t]*>.*$/gmu;
const LINK = /!?\[[^\]\n]*\]\([^)\n]*\)/gu;
const ADDRESS = /<?\b(?:https?|ftp):\/\/[^\s>]*>?/giu;
/** A word character, a mark or two of closing, then the mark: and what follows it ends the sentence. */
const SENTENCE_END = /[\p{L}\p{N}][)"'\]*_»”’]*[ \t]?\?+(?=[\s)"'\]*_»”’]|$)/u;

/** Whether `words` hold a question outside code, quoted lines, links and addresses. */
export function holdsQuestion(words: string): boolean {
  const bare = words
    .replace(FENCED, ' ')
    .replace(INLINE_CODE, ' ')
    .replace(QUOTED_LINE, ' ')
    .replace(LINK, ' ')
    .replace(ADDRESS, ' ');
  return SENTENCE_END.test(bare);
}
