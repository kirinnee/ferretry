/** A sum by its sign, and the names of money. */
const SIGNED_SUM = String.raw`[$€£¥]\s?\d|\d\s?[$€£¥]`;
const CURRENCY = String.raw`usd|eur|dollars?|euros?|cents?`;
/** What is DONE with money. */
const SPENDING = String.raw`buy|buys|purchases?|spends?`;
/** Money, by a sign or a word. */
const MONEY = new RegExp(String.raw`${SIGNED_SUM}|\b(?:${CURRENCY}|${SPENDING}|costs?|charges?|charged|paid|pays?|payments?|bills?|billed|billing|fees?)\b`, 'iu');
/** A number beside a currency, or an act that spends. */
const SUM_OR_SPENDING = new RegExp(String.raw`${SIGNED_SUM}|\d\s?(?:${CURRENCY})\b|\b(?:(?:${CURRENCY})\s?\d|(?:${SPENDING})\b)`, 'iu');
/** Something deleted, or something everybody sees. */
const GONE_OR_PUBLIC: readonly RegExp[] = [
  /\b(?:deletes?|deleted|deleting|deletion|removes?|removed|removing|erases?|erased|wipes?|wiped|destroys?|destroyed|drops?|dropped|lost|irreversibl[ey]|cannot be undone|can’t be undone|can't be undone)\b/iu,
  /\b(?:public|publicly|publish(?:es|ed|ing)?|everybody|everyone|releases?|released|releasing|goes live|go live)\b/iu,
];
const HEAVY: readonly RegExp[] = [MONEY, ...GONE_OR_PUBLIC];

/**
 * Whether what is written about an answer (what it means, what happens after it) says that it costs money, deletes something or goes public: a chat, and a list that
 * is read out, give only the label, so such a question is read in its item first. ONE RULE for the ferret's own chat in the app and for an app that
 * reaches this computer over the MCP server. IT READS WORDS, so it can only hold an answer back, never offer one, and a consequence in other words
 * is missed; what gives a right is never left to it (`answeredInChat`).
 */
export const saysHeavy = (details: readonly (string | undefined)[]): boolean =>
  details.some(detail => detail !== undefined && HEAVY.some(words => words.test(detail)));

/**
 * The same for the TITLE of a question: it names the subject, so a word of a price ("pay", "cost", "fee") says nothing of what the answer does. With
 * Yes and No it is the act itself ("Delete the old list?", "Buy the till?"), so a sum, an act that spends, something deleted and something public count.
 */
export const titleSaysHeavy = (title: string): boolean => [SUM_OR_SPENDING, ...GONE_OR_PUBLIC].some(words => words.test(title));
