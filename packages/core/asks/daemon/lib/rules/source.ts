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
 * A message of more than {@link MAX_MESSAGE_LETTERS} letters is not read at all (a pasted log is not a sentence of the owner's), and every step
 * here takes time in proportion to the text, never its square. A colon label holds for every paragraph under it until a list, a heading, a
 * quotation or the next colon label; an open quote mark holds over line breaks.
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
const END_MARKS = /(?<![.!?])[.!?]+["'”’)\]]*(?=\s|$)/gu;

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

const ALNUM = /[\p{L}\p{N}]/u;

/** A word without the punctuation at its edges, in one pass (a regex over a long run of marks takes the square of its length). */
function trimEdges(word: string): string {
  const chars = [...word];
  let from = 0;
  let to = chars.length;
  while (from < to && !ALNUM.test(chars[from] ?? '')) from++;
  while (to > from && !ALNUM.test(chars[to - 1] ?? '')) to--;
  return chars.slice(from, to).join('');
}

/** The words of a text: lower case, no quote marks, no punctuation at a word's edge ("fixes." is "fixes"). */
const wordsOf = (text: string): string[] =>
  text
    .replaceAll(QUOTES, '')
    .toLowerCase()
    .split(/\s+/u)
    .map(trimEdges)
    .filter(word => word !== '');

/** How many colon labels may stand in a row before a sentence ("From now on: also: …"). */
const MAX_LABELS_IN_A_ROW = 4;

/** A label is a dozen words at most: a longer run of text is no plain label and is not read to find out. */
const MAX_LABEL_CHARS = 200;

/** A message longer than this is not read at all: its words stay a note (a pasted log is not a sentence of the owner's). */
const MAX_MESSAGE_LETTERS = 50_000;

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
  word.length <= 12 &&
  ABBREVIATIONS.has(
    word
      .toLowerCase()
      .replace(/^[^\p{L}\p{N}]+/u, '')
      .replace(/[.!?"'”’)\]]+$/u, ''),
  );

/** The word that ends at `to` in `text`: from the last space (not before `floor`) to `to`; found by index, never by a regex over the text. */
const wordBefore = (text: string, to: number, floor = 0): string =>
  text.slice(Math.max(text.lastIndexOf(' ', to - 1), text.lastIndexOf('\t', to - 1), floor - 1) + 1, to);

/** The sentences of ONE run of text. */
function sentencesOf(
  text: string,
  open: { quoted: boolean; bracketed: number } = { quoted: false, bracketed: 0 },
): Sentence[] {
  const found: Sentence[] = [];
  let start = 0;
  let quoted = open.quoted;
  let bracketed = open.bracketed;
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
    if (match[0] === '.' && isAbbreviation(wordBefore(text, at, start))) continue;
    push(text.slice(start, at + match[0].length), match[0].includes('?'));
    start = at + match[0].length;
  }
  push(text.slice(start), false);
  open.quoted = quoted;
  open.bracketed = bracketed;
  return found;
}

/** Whether a line closes a sentence: ends in a mark that is not an abbreviation's or a pause's. */
const endsSentence = (line: string): boolean =>
  /[.!?]["'”’)\]]*$/u.test(line) && !/\.\.["'”’)\]]*$/u.test(line) && !isAbbreviation(wordBefore(line, line.length));

/** A line that opens a section: a `#` heading, or a line that is only bold. */
const isHeading = (line: string): boolean => line.startsWith('#') || /^(\*\*|__)(.+)\1$/u.test(line);

/** A run of lines being read as one piece of text: its lines are joined once, when it ends. */
interface Carry {
  readonly parts: string[];
  length: number;
  readonly counts: boolean;
  readonly item: boolean;
}

/** Whether a short text is a plain label; a long one is not, and is not read. */
const labelPlain = (text: string): boolean => text.length <= MAX_LABEL_CHARS && plainLabel(wordsOf(text));

const carryPlain = (carry: Carry): boolean => carry.length <= MAX_LABEL_CHARS && labelPlain(carry.parts.join(' '));

/** The sentences of a whole message that may count, in order. See the header for what is left out. */
function countingSentences(message: string): Sentence[] {
  const out: Sentence[] = [];
  /** An open quote mark or bracket is carried from line to line. */
  const quote = { quoted: false, bracketed: 0 };
  let carry: Carry | undefined;
  /** Whether the last heading is a plain label. */
  let headingPlain = true;
  /** Whether any line of text came before, and whether the last one is a plain label. */
  let seenText = false;
  let lastTextPlain = false;
  /**
   * Whether the last colon label is plain: it holds for every paragraph under it until a list, a heading, a quotation, a code block or
   * the next colon label.
   */
  let pending: boolean | undefined;
  /** The lists that are open, outermost first, by indent; and whether the item before is a plain label. */
  let lists: { indent: number; ok: boolean }[] = [];
  let itemPlain = false;
  let inCode = false;
  let ended = true;
  const flush = (): void => {
    if (carry !== undefined) {
      const said = sentencesOf(carry.parts.join(' '), quote);
      if (carry.counts) for (const sentence of said) out.push(sentence);
    }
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
      headingPlain = labelPlain(line);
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
      else if (indent > top.indent) lists.push({ indent, ok: top.ok && itemPlain });
      const body = line.slice(item[0].length);
      carry = { parts: [body], length: body.length, counts: (lists.at(-1)?.ok ?? false) && headingPlain, item: true };
      itemPlain = labelPlain(body);
      ended = endsSentence(body);
      pending = undefined;
      continue;
    }
    if (carry !== undefined && !ended) {
      carry.parts.push(line);
      carry.length += line.length + 1;
      if (carry.item) itemPlain = carryPlain(carry);
      else {
        lastTextPlain = carryPlain(carry);
        if (ENDS_IN_COLON.test(line)) pending = lastTextPlain;
      }
    } else {
      flush();
      lists = [];
      carry = { parts: [line], length: line.length, counts: (pending ?? true) && headingPlain, item: false };
      seenText = true;
      lastTextPlain = labelPlain(line);
      if (ENDS_IN_COLON.test(line)) pending = lastTextPlain;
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
  // A label is a few words and at most four labels stand in a row: a run of colons is no list of labels and is not read to the end.
  for (let at = 0; at < parts.length && at <= MAX_LABELS_IN_A_ROW; at++) {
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
  return messages.some(
    message =>
      message.length <= MAX_MESSAGE_LETTERS &&
      countingSentences(message).some(
        sentence =>
          !sentence.doubtful &&
          readingsOf(sentence.text).some(
            reading => reading.length === ruleWords.length && reading.every((word, at) => word === ruleWords[at]),
          ),
      ),
  );
}
