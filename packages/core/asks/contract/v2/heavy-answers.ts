/** Money, something deleted, or something everybody sees. */
const HEAVY: readonly RegExp[] = [
  /[$€£¥]\s?\d|\d\s?[$€£¥]|\b(?:usd|eur|dollars?|euros?|cents?|costs?|charges?|charged|paid|pays?|payments?|buy|buys|purchases?|bills?|billed|billing|spends?|fees?)\b/iu,
  /\b(?:deletes?|deleted|deleting|deletion|removes?|removed|removing|erases?|erased|wipes?|wiped|destroys?|destroyed|drops?|dropped|lost|irreversibl[ey]|cannot be undone|can’t be undone|can't be undone)\b/iu,
  /\b(?:public|publicly|publish(?:es|ed|ing)?|everybody|everyone|releases?|released|releasing|goes live|go live)\b/iu,
];

/**
 * Whether what is written about an answer (what it means, what happens after it) says that it costs money, deletes something or goes public: a chat, and a list that
 * is read out, give only the label, so such a question is read in its item first. ONE RULE for the ferret's own chat in the app and for an app that
 * reaches this computer over the MCP server. IT READS WORDS, so it can only hold an answer back, never offer one, and a consequence in other words
 * is missed; what gives a right is never left to it (`answeredInChat`).
 */
export const saysHeavy = (details: readonly (string | undefined)[]): boolean =>
  details.some(detail => detail !== undefined && HEAVY.some(words => words.test(detail)));
