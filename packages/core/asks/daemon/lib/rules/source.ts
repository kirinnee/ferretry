/**
 * WHETHER A RULE'S WORDS ARE THE OWNER'S: they must be one WHOLE sentence of one message the owner really sent the ferret. Stricter than
 * Board's reading of a task's ask (`ownerWordsMatch`), because a rule is read again as the owner's word after every compaction and a
 * piece of a sentence can mean the opposite ("delete files without asking me" out of "Never delete files without asking me"). In doubt it
 * is a note: that costs nothing, the ferret is told why and writes the whole sentence.
 *
 * - A sentence ends at `.` `!` `?` (and a quote mark or bracket right after it) only when a space or the end of the text follows, so not
 *   in "5.0" or "package.json", and not after `e.g.` `i.e.` `etc.` `vs.`; `;` ends nothing, and neither do `...` and `…`. A line break ends a
 *   sentence only when the line before it ended with such a mark or was empty ("Please do not\ndelete the old branches" is ONE sentence).
 *   A sentence that asks (`?`), trails off (`...`, `…`), opens with a quote mark or begins inside an open double quote confirms nothing; a
 *   line that starts with `>` and a code block are quotations and confirm nothing.
 * - A list item counts only when the message BEGINS with the list or the last line of text before the list is a plain label (colon, `#`
 *   marks, bold and empty lines make no difference); a list under a deeper item that is not a plain label, and everything under a heading
 *   (`#` or a bold line) that is not a plain label, never count. A line that follows an item and does not end it belongs to the item.
 * - A label before a colon may be left off ("From now on: stop asking me before small fixes.") only when every word of it is in the small
 *   allow list {@link LABEL_WORDS}. Any other label ("Avoid this: …", "Never do these:", "They told me: …") means the sentence after it
 *   counts only whole, if at all.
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

/** A mark that may end a sentence, with the closing quote or bracket after it, when a space or the end of the text follows it. */
const END_MARKS = /[.!?]+["'”’)\]]*(?=\s|$)/gu;

/** Words an abbreviation ends in a `.` that is not a sentence end (matched after the punctuation at its edges is off). */
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  'e.g',
  'i.e',
  'etc',
  'vs',
  'esp',
  'incl',
  'excl',
  'approx',
  'resp',
]);

/** A list item's marker: a dash, a bullet or a number. */
const ITEM = /^(?:[-*•+–]|\d{1,3}[.)])\s+/u;

/** A pause: the sentence that holds it hesitates. */
const TRAILS_OFF = /\.\.|…/u;

/** A sentence that opens with a quote mark is somebody else's words. */
const OPENS_QUOTE = /^["“„«‘'`]/u;

/** A line that ends in a colon, wide colon included. */
const ENDS_IN_COLON = /[:：]$/u;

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
  /** Asks, hesitates or quotes: it does not say. */
  readonly doubtful: boolean;
}

/** Whether a word (or the last word of a line) is an abbreviation, whatever punctuation stands at its edges ("(e.g." is "e.g"). */
const isAbbreviation = (word: string): boolean =>
  ABBREVIATIONS.has(
    word
      .toLowerCase()
      .replace(/^[^\p{L}\p{N}]+/u, '')
      .replace(/[.!?"'”’)\]]+$/u, ''),
  );

const lastWord = (text: string): string => /(\S+)$/u.exec(text)?.[1] ?? '';

/** The sentences of ONE run of text. */
function sentencesOf(text: string): Sentence[] {
  const found: Sentence[] = [];
  let start = 0;
  let quoted = false;
  let bracketed = 0;
  const push = (part: string, asks: boolean): void => {
    if (wordsOf(part).length > 0) {
      const doubtful = asks || quoted || bracketed > 0 || OPENS_QUOTE.test(part.trimStart()) || TRAILS_OFF.test(part);
      found.push({ text: part, doubtful });
    }
    for (const char of part) {
      if (char === '(' || char === '[') bracketed += 1;
      else if ((char === ')' || char === ']') && bracketed > 0) bracketed -= 1;
      else if (char === '"') quoted = !quoted;
      else if (char === '“') quoted = true;
      else if (char === '”') quoted = false;
    }
  };
  for (const match of text.matchAll(END_MARKS)) {
    const at = match.index;
    if (match[0].includes('..')) continue;
    if (match[0] === '.' && isAbbreviation(lastWord(text.slice(start, at)))) continue;
    push(text.slice(start, at + match[0].length), match[0].includes('?'));
    start = at + match[0].length;
  }
  push(text.slice(start), false);
  return found;
}

/** Whether a line closes a sentence: ends in a mark that is not an abbreviation's or a pause's. */
const endsSentence = (line: string): boolean =>
  /[.!?]["'”’)\]]*$/u.test(line) && !/\.\.["'”’)\]]*$/u.test(line) && !isAbbreviation(lastWord(line));

/** A line that opens a section: a `#` heading, or a line that is only bold. */
const isHeading = (line: string): boolean => line.startsWith('#') || /^(\*\*|__)(.+)\1$/u.test(line);

/** The sentences of a whole message that may count, in order. See the header for what is left out. */
function countingSentences(message: string): Sentence[] {
  const out: Sentence[] = [];
  /** The text being read, and whether it counts; `item` for a list item (a following line that does not end it belongs to it). */
  let carry: { text: string; counts: boolean; item: boolean } | undefined;
  /** Whether the last heading is a plain label. */
  let headingPlain = true;
  /** Whether any line of text came before, and whether the last one is a plain label. */
  let seenText = false;
  let lastTextPlain = false;
  /** Whether the colon label on the line before, if any, is plain: it gates the paragraph that follows (blank lines make no difference). */
  let pending: boolean | undefined;
  /** The lists that are open, outermost first, by indent; and the words of the item before. */
  let lists: { indent: number; ok: boolean }[] = [];
  let itemWords: string[] = [];
  let inCode = false;
  let ended = true;
  const flush = (): void => {
    if (carry?.counts === true) out.push(...sentencesOf(carry.text));
    carry = undefined;
  };
  const text = (plain: boolean): void => {
    seenText = true;
    lastTextPlain = plain;
    lists = [];
    pending = undefined;
    ended = true;
  };
  for (const raw of message.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith('```')) {
      flush();
      inCode = !inCode;
      text(false);
      continue;
    }
    if (inCode) continue;
    if (line === '') {
      flush();
      ended = true;
      continue;
    }
    if (line.startsWith('>')) {
      flush();
      text(false);
      continue;
    }
    if (isHeading(line)) {
      flush();
      headingPlain = plainLabel(wordsOf(line));
      text(headingPlain);
      continue;
    }
    const item = ITEM.exec(line);
    if (item !== null) {
      flush();
      const indent = raw.length - raw.trimStart().length;
      while (lists.length > 0 && (lists.at(-1)?.indent ?? 0) > indent) lists.pop();
      const top = lists.at(-1);
      if (top === undefined) lists.push({ indent, ok: !seenText || lastTextPlain });
      else if (indent > top.indent) lists.push({ indent, ok: top.ok && plainLabel(itemWords) });
      const body = line.slice(item[0].length);
      carry = { text: body, counts: (lists.at(-1)?.ok ?? false) && headingPlain, item: true };
      itemWords = wordsOf(body);
      ended = endsSentence(body);
      pending = undefined;
      continue;
    }
    if (carry !== undefined && !ended) {
      carry.text = `${carry.text} ${line}`;
      if (carry.item) itemWords = wordsOf(carry.text);
      else lastTextPlain = plainLabel(wordsOf(carry.text));
      pending = undefined;
    } else {
      flush();
      lists = [];
      const counts = (pending ?? true) && headingPlain;
      carry = { text: line, counts, item: false };
      seenText = true;
      lastTextPlain = plainLabel(wordsOf(line));
      pending = ENDS_IN_COLON.test(line) ? lastTextPlain : undefined;
    }
    ended = endsSentence(line);
  }
  flush();
  return out;
}

/** What a sentence can be said as: the whole of it, and what follows a plain label before a colon. */
function readingsOf(sentence: string): string[][] {
  const parts = sentence.split(/[:：]/u);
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
  if (rule.length !== 1 || only === undefined || only.doubtful || ruleWords.length < MIN_RULE_WORDS) return false;
  return messages.some(message =>
    countingSentences(message).some(
      sentence =>
        !sentence.doubtful &&
        readingsOf(sentence.text).some(
          reading => reading.length === ruleWords.length && reading.every((word, at) => word === ruleWords[at]),
        ),
    ),
  );
}
