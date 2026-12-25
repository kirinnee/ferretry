/**
 * WHETHER A RULE'S WORDS ARE THE OWNER'S: they must be one WHOLE sentence of one message the owner really sent the ferret. Stricter than
 * Board's reading of a task's ask (`ownerWordsMatch`), because a rule is read again as the owner's word after every compaction and a
 * piece of a sentence can mean the opposite ("delete files without asking me" out of "Never delete files without asking me").
 *
 * - A sentence runs from the start of the message, a line break or a sentence end (`.` `!` `?` `…` `;`) to the next one; a rule never runs
 *   over an end, and a sentence that ends in `?` confirms nothing.
 * - A short label before a colon may be left off ("From now on: stop asking me before small fixes."), unless the label says no, never,
 *   if, unless, only … ({@link CONDITIONS}).
 * - At least {@link MIN_RULE_WORDS} words, after folding spaces, capitals, quote marks and the punctuation at a word's edge; a rule that leaves
 *   words out (`...`, `…`) or joins two messages (` / `) never matches; a paraphrase does not match.
 *
 * A part of a sentence is kept as the ferret's own note (the answer says so). Pure: the messages come in.
 */

/** The fewest words a rule may rest on: "ok" or "stop it" could sit in any message. */
const MIN_RULE_WORDS = 3;

/** The longest label a rule may leave off before a colon. */
const MAX_LABEL_WORDS = 6;

/** Where a rule leaves words out or joins two messages. */
const JOINS = /\.{2,}|…|\s\/\s/u;

/** Quote marks of every kind. */
const QUOTES = /["'`´‘’‚‛“”„‟«»‹›]/gu;

/** A sentence and the run of marks that ends it; a line break, `;` and the marks end one. */
const SENTENCE = /([^.!?…;\n\r]+)([.!?…]*)/gu;

/** Words that turn or cut a meaning: a label holding one of them is not left off ("Unless I am away: stop asking me"). Quote marks are already folded away. */
const CONDITIONS: ReadonlySet<string> = new Set([
  'not',
  'no',
  'never',
  'dont',
  'cannot',
  'cant',
  'wont',
  'shouldnt',
  'without',
  'unless',
  'until',
  'if',
  'when',
  'only',
  'except',
  'but',
]);

/** The words of a text: lower case, no quote marks, no punctuation at a word's edge ("fixes." is "fixes"). */
const wordsOf = (text: string): string[] =>
  text
    .replaceAll(QUOTES, '')
    .toLowerCase()
    .split(/\s+/u)
    .map(word => word.replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(word => word !== '');

/** The sentences of a text, as word lists; a question is left out (it asks, it does not say). */
function sentencesOf(text: string): { readonly words: string[]; readonly question: boolean }[] {
  const found: { words: string[]; question: boolean }[] = [];
  for (const match of text.matchAll(SENTENCE)) {
    const words = wordsOf(match[1] ?? '');
    if (words.length > 0) found.push({ words, question: (match[2] ?? '').includes('?') });
  }
  return found;
}

/** What a sentence can be said as: the whole of it, and what follows a short, plain label before a colon. */
function readingsOf(sentence: string): string[][] {
  const parts = sentence.split(':');
  const readings: string[][] = [];
  for (let at = 0; at < parts.length; at++) {
    const label = parts.slice(0, at).flatMap(part => wordsOf(part));
    if (at > 0 && (label.length > MAX_LABEL_WORDS || label.some(word => CONDITIONS.has(word)))) break;
    readings.push(wordsOf(parts.slice(at).join(':')));
  }
  return readings;
}

/** Whether `words` are one whole sentence (or a sentence after a plain label) of one of the owner's `messages`. */
export function ownerSaidIt(words: string, messages: readonly string[]): boolean {
  if (JOINS.test(words)) return false;
  const rule = sentencesOf(words);
  const only = rule[0];
  if (rule.length !== 1 || only === undefined || only.question || only.words.length < MIN_RULE_WORDS) return false;
  return messages.some(message => {
    for (const match of message.matchAll(SENTENCE)) {
      if ((match[2] ?? '').includes('?')) continue;
      for (const reading of readingsOf(match[1] ?? ''))
        if (reading.length === only.words.length && reading.every((word, at) => word === only.words[at])) return true;
    }
    return false;
  });
}
