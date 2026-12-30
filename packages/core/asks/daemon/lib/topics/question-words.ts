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
const SENTENCE_END = /[\p{L}\p{N}][)"'\]*_»”’]*[ \t]?\?+(?=[\s)"'\]*_»”’]|$)/gu;
/** Where the sentence of a mark begins: after the last end of a sentence or line before it. */
const SENTENCE_BREAK = /[.!?][)"'\]*_»”’]*[ \t]+|\n/gu;

/**
 * A small closing word with its mark ends an order ("ok keep going ok?", "faster ok? i need it asap", "yes do it, right?") and asks nothing. It is no
 * question when the sentence does not begin like a question and the closing word has something in front of it: two words, or one with more written after
 * the mark. "right" is narrower ("so South is cheaper, right?" is a question even with its comma): only a sentence that begins with a word of an order
 * frees it. Alone ("ok?") it stays one. In doubt it stays a question: nothing is lost then, and an order that comes back is the cheaper mistake.
 */
const CLOSER = /^(.*?)(?:^|[\s,;:-])(ok|okay|yeah|yes|please|yknw|you know|right)[)"'\]*_»”’]*$/isu;
const QUESTION_BEGINS = new Set([
  'what',
  'why',
  'how',
  'which',
  'who',
  'whose',
  'whom',
  'when',
  'where',
  'is',
  'are',
  'was',
  'were',
  'am',
  'do',
  'does',
  'did',
  'can',
  'could',
  'will',
  'would',
  'should',
  'shall',
  'may',
  'might',
  'has',
  'have',
  'had',
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "don't",
  "doesn't",
  "didn't",
  "can't",
  "couldn't",
  "won't",
  "wouldn't",
  "shouldn't",
  "hasn't",
  "haven't",
  "hadn't",
  'you',
  'u',
  'sure',
  'so',
  'any',
  'anything',
]);
const ORDER_BEGINS = new Set([
  'yes',
  'yeah',
  'ok',
  'okay',
  'sure',
  'go',
  'do',
  'just',
  'please',
  'keep',
  'take',
  'build',
  'make',
  'use',
  'start',
  'stop',
  'merge',
  'send',
  'leave',
]);
const wordsOf = (text: string): readonly string[] => text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) ?? [];

/** Whether the sentence before a mark (and whether more was written after it) is an order with a closing word. */
const closesAnOrder = (sentence: string, moreAfter: boolean): boolean => {
  const found = CLOSER.exec(sentence.trim());
  if (found === null) return false;
  const front = wordsOf(found[1] ?? '');
  const first = front[0];
  if (first === undefined) return false;
  if (found[2]?.toLowerCase() === 'right') return ORDER_BEGINS.has(first);
  return !QUESTION_BEGINS.has(first) && (front.length >= 2 || moreAfter);
};

/** Whether `words` hold a question outside code, quoted lines, links and addresses. */
export function holdsQuestion(words: string): boolean {
  const bare = words
    .replace(FENCED, ' ')
    .replace(INLINE_CODE, ' ')
    .replace(QUOTED_LINE, ' ')
    .replace(LINK, ' ')
    .replace(ADDRESS, ' ');
  for (const mark of bare.matchAll(SENTENCE_END)) {
    const end = mark.index + mark[0].length;
    let start = 0;
    for (const found of bare.slice(0, end).matchAll(SENTENCE_BREAK)) start = found.index + found[0].length;
    const sentence = bare.slice(start, end).replace(/[ \t]*\?+$/u, '');
    if (!closesAnOrder(sentence, /[\p{L}\p{N}]/u.test(bare.slice(end)))) return true;
  }
  return false;
}
