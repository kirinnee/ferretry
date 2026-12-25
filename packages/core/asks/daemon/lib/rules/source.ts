/**
 * WHETHER A RULE'S WORDS ARE THE OWNER'S: they must be one WHOLE sentence of one message the owner really sent the ferret. Stricter than
 * Board's reading of a task's ask (`ownerWordsMatch`), because a rule is read again as the owner's word after every compaction and a
 * piece of a sentence can mean the opposite ("delete files without asking me" out of "Never delete files without asking me"). In doubt it
 * is a note: that costs nothing, the ferret is told why and writes the whole sentence.
 *
 * - A sentence ends at `.` `!` `?` `…` only when a space or the end of the text follows (so not in "5.0"), and not after `e.g.` `i.e.`
 *   `etc.` `vs.`; `;` ends nothing. A line break ends a sentence only when the line before it ended with such a mark or was empty
 *   ("Please do not\ndelete the old branches" is ONE sentence). A sentence that ends in `?` confirms nothing; a line that starts with `>`
 *   is a quotation and confirms nothing.
 * - A label before a colon may be left off ("From now on: stop asking me before small fixes.") only when every word of it is in the small
 *   allow list {@link LABEL_WORDS}. The same list decides for every item of a list, and every line of a block, under a line that ends in
 *   `:` ("Rules:\n- use pnpm" confirms; "Never do these:\n- merge without asking me" does not). Any other label means the sentence after
 *   it counts only whole, if at all.
 * - At least {@link MIN_RULE_WORDS} words, after folding spaces, capitals, quote marks and the punctuation at a word's edge; a rule that leaves
 *   words out (`...`, `…`) or joins two messages (` / `) never matches; a paraphrase does not match.
 *
 * Pure: the messages come in.
 */

/** The fewest words a rule may rest on: "ok" or "stop it" could sit in any message. */
const MIN_RULE_WORDS = 3;

/** Where a rule leaves words out or joins two messages. */
const JOINS = /\.{2,}|…|\s\/\s/u;

/** Quote marks of every kind. */
const QUOTES = /["'`´‘’‚‛“”„‟«»‹›]/gu;

/** A mark that may end a sentence, when a space, a closing quote or bracket, or the end of the text follows it (so not in "tmp.old" or "package.json"). */
const END_MARKS = /[.!?…]+(?=["'”’)\]]*(?:\s|$))/gu;

/** Words an abbreviation ends in a `.` that is not a sentence end. */
const ABBREVIATIONS: ReadonlySet<string> = new Set(['e.g', 'i.e', 'etc', 'vs']);

/** A list item's marker: a dash, a bullet or a number. */
const ITEM = /^(?:[-*•+–]|\d{1,3}[.)])\s+/u;

/**
 * The only words a label before a colon may hold if what follows it is to count ("From now on: …", "A newer rule on that: …"). An allow list:
 * a label that says anything else ("Avoid this: …", "Never do these:", "They told me: …") may turn what follows into its opposite.
 */
const LABEL_WORDS: ReadonlySet<string> = new Set([
  'from',
  'now',
  'on',
  'a',
  'an',
  'the',
  'new',
  'newer',
  'rule',
  'rules',
  'my',
  'that',
  'this',
  'it',
  'one',
  'more',
  'thing',
  'also',
  'and',
  'please',
  'remember',
  'note',
  'important',
  'again',
  'today',
]);

/** The words of a text: lower case, no quote marks, no punctuation at a word's edge ("fixes." is "fixes"). */
const wordsOf = (text: string): string[] =>
  text
    .replaceAll(QUOTES, '')
    .toLowerCase()
    .split(/\s+/u)
    .map(word => word.replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(word => word !== '');

/** Whether a label (the words before a colon) is one that may be left off. */
const plainLabel = (label: readonly string[]): boolean =>
  label.length > 0 && label.every(word => LABEL_WORDS.has(word));

interface Sentence {
  readonly text: string;
  readonly question: boolean;
}

/** The sentences of ONE run of text: ended by a mark followed by a space or the end, not after an abbreviation. */
function sentencesOf(text: string): Sentence[] {
  const found: Sentence[] = [];
  let start = 0;
  for (const match of text.matchAll(END_MARKS)) {
    const at = match.index;
    const before = /(\S+)$/u.exec(text.slice(start, at))?.[1]?.toLowerCase() ?? '';
    if (match[0] === '.' && ABBREVIATIONS.has(before)) continue;
    found.push({ text: text.slice(start, at), question: match[0].includes('?') });
    start = at + match[0].length;
  }
  if (text.slice(start).trim() !== '') found.push({ text: text.slice(start), question: false });
  return found.filter(sentence => wordsOf(sentence.text).length > 0);
}

/**
 * The sentences of a whole message that may count, in order: the lines are joined into sentences as described above, a quotation is left out,
 * and everything under a label that is not plain (a header line ending in `:`) is left out, over one empty line, until two empty lines.
 */
function countingSentences(message: string): Sentence[] {
  const out: Sentence[] = [];
  let carry: string | undefined;
  /** The label that was active when `carry` began. */
  let carryGate: readonly string[] | undefined;
  /** The label of the last header line, while it applies. */
  let label: readonly string[] | undefined;
  let prevEnded = true;
  let blanks = 0;
  const allowed = (gate: readonly string[] | undefined): boolean => gate === undefined || plainLabel(gate);
  const flush = (): void => {
    if (carry !== undefined && allowed(carryGate)) out.push(...sentencesOf(carry));
    carry = undefined;
  };
  for (const raw of message.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === '') {
      flush();
      prevEnded = true;
      blanks += 1;
      if (blanks >= 2) label = undefined;
      continue;
    }
    blanks = 0;
    if (line.startsWith('>')) {
      flush();
      prevEnded = true;
      continue;
    }
    const item = ITEM.exec(line);
    if (item !== null) {
      flush();
      if (allowed(label)) out.push(...sentencesOf(line.slice(item[0].length)));
      prevEnded = true;
      continue;
    }
    if (carry === undefined || prevEnded) {
      flush();
      carry = line;
      carryGate = label;
    } else carry = `${carry} ${line}`;
    prevEnded = /[.!?…]["'”’)\]]*$/u.test(line);
    if (line.endsWith(':')) label = wordsOf(carry.slice(0, -1));
  }
  flush();
  return out;
}

/** What a sentence can be said as: the whole of it, and what follows a plain label before a colon. */
function readingsOf(sentence: string): string[][] {
  const parts = sentence.split(':');
  const readings: string[][] = [];
  for (let at = 0; at < parts.length; at++) {
    if (at > 0 && !plainLabel(parts.slice(0, at).flatMap(part => wordsOf(part)))) break;
    readings.push(wordsOf(parts.slice(at).join(':')));
  }
  return readings;
}

/** Whether `words` are one whole sentence (or a sentence after a plain label) of one of the owner's `messages`. */
export function ownerSaidIt(words: string, messages: readonly string[]): boolean {
  if (JOINS.test(words)) return false;
  const rule = sentencesOf(words.replaceAll(/\s+/gu, ' '));
  const only = rule[0];
  const ruleWords = only === undefined ? [] : wordsOf(only.text);
  if (rule.length !== 1 || only === undefined || only.question || ruleWords.length < MIN_RULE_WORDS) return false;
  return messages.some(message =>
    countingSentences(message).some(
      sentence =>
        !sentence.question &&
        readingsOf(sentence.text).some(
          reading => reading.length === ruleWords.length && reading.every((word, at) => word === ruleWords[at]),
        ),
    ),
  );
}
