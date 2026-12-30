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
/** Words are read without their apostrophes (a phone writes ’, he writes none): "isn’t", "isn't" and "isnt" are one word. */
const QUESTION_BEGINS = new Set(
  (
    'what why how which who whose whom when where if is are was were am do does did can could will would should shall may might has have had ' +
    'isnt arent wasnt werent dont doesnt didnt cant couldnt wont wouldnt shouldnt hasnt havent hadnt ' +
    'whats hows wheres whos whys whens you u sure so any anything'
  ).split(' '),
);
const ORDER_BEGINS = new Set(
  'yes yeah ok okay sure go do just please keep take build make use start stop merge send leave'.split(' '),
);
/** Small words that open a sentence and are no part of what it says: the sentence is read from the word behind them too. */
const LEADING = new Set([
  'and',
  'but',
  'or',
  'also',
  'wait',
  'hmm',
  'well',
  'no',
  'ok',
  'okay',
  'yes',
  'yeah',
  'btw',
  'then',
  'so',
]);
/** What "do" is followed by when it is an order ("do it", "do both") and no question ("do you think"). */
const DO_OBJECTS = new Set(['it', 'that', 'this', 'them', 'both', 'all', 'the', 'a', 'or', 'b']);
const wordsOf = (text: string): readonly string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) ?? []).map(word => word.replace(/['’]/gu, ''));

/** Whether the sentence before a mark (and whether more was written after it) is an order with a closing word. */
const closesAnOrder = (sentence: string, moreAfter: boolean): boolean => {
  const found = CLOSER.exec(sentence.trim());
  if (found === null) return false;
  const front = wordsOf(found[1] ?? '');
  const first = front[0];
  if (first === undefined) return false;
  // A small word in front hides nothing: what begins the sentence is the first word that is not one of them.
  const lead = front.findIndex(word => !LEADING.has(word));
  const begin = lead < 0 ? undefined : front[lead];
  const questioning =
    QUESTION_BEGINS.has(first) ||
    (begin !== undefined && QUESTION_BEGINS.has(begin) && !(begin === 'do' && DO_OBJECTS.has(front[lead + 1] ?? '')));
  // "right" is narrower: only a sentence that begins with a word of an order frees it ("so South is cheaper, right?" is a question).
  if (found[2]?.toLowerCase() === 'right') return ORDER_BEGINS.has(first) && !questioning;
  return !questioning && (front.length >= 2 || moreAfter);
};

/** Whether `words` hold a question outside code, quoted lines, links and addresses. */
export function holdsQuestion(words: string): boolean {
  const bare = words
    .replace(FENCED, ' ')
    .replace(INLINE_CODE, ' ')
    .replace(QUOTED_LINE, ' ')
    .replace(LINK, ' ')
    .replace(ADDRESS, ' ');
  const breaks = [...bare.matchAll(SENTENCE_BREAK)].map(found => found.index + found[0].length);
  let seen = 0;
  let start = 0;
  for (const mark of bare.matchAll(SENTENCE_END)) {
    const end = mark.index + mark[0].length;
    // The begin of this sentence: the last break before the mark. Marks come in order, so the pointer only moves on: one way through the text.
    while (seen < breaks.length && (breaks[seen] as number) <= mark.index) {
      start = breaks[seen] as number;
      seen += 1;
    }
    const sentence = bare.slice(start, end).replace(/[ \t]*\?+$/u, '');
    if (!closesAnOrder(sentence, /[\p{L}\p{N}]/u.test(bare.slice(end)))) return true;
  }
  return false;
}
