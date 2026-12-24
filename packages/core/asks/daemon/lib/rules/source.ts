/**
 * WHETHER A RULE'S WORDS ARE THE OWNER'S: they must stand, whole and in a row, in one message the owner really sent the ferret.
 * Stricter than Board's reading of a task's ask (`ownerWordsMatch`), because a rule is read again as the owner's word after every
 * compaction: at least {@link MIN_RULE_WORDS} words, contiguous, after folding spaces, capitals, quote marks and the punctuation at a
 * word's edge; a rule that leaves words out (`...`, `…`) or joins two messages (` / `) never matches; a paraphrase does not match.
 * Pure: the messages come in.
 */

/** The fewest words a rule may rest on: "ok" or "stop it" could sit in any message. */
const MIN_RULE_WORDS = 3;

/** Where a rule leaves words out or joins two messages. */
const JOINS = /\.{2,}|…|\s\/\s/u;

/** Quote marks of every kind. */
const QUOTES = /["'`´‘’‚‛“”„‟«»‹›]/gu;

/** The words of a text: lower case, no quote marks, no punctuation at a word's edge ("fixes." is "fixes"). */
const wordsOf = (text: string): string[] =>
  text
    .replaceAll(QUOTES, '')
    .toLowerCase()
    .split(/\s+/u)
    .map(word => word.replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(word => word !== '');

/** Whether `words` stand contiguously, whole word for whole word, in one of the owner's `messages`. */
export function ownerSaidIt(words: string, messages: readonly string[]): boolean {
  if (JOINS.test(words)) return false;
  const rule = wordsOf(words);
  if (rule.length < MIN_RULE_WORDS) return false;
  return messages.some(message => {
    const said = wordsOf(message);
    for (let start = 0; start + rule.length <= said.length; start++)
      if (rule.every((word, at) => said[start + at] === word)) return true;
    return false;
  });
}
