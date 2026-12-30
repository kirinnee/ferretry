/**
 * THE ADDED PART OF A REPLY: the item as the person READ it, written after their words so the ferret, the chat card and every other reader
 * know what a pick or a line was about. One grammar, written here and read here (docs/standards/fact-ownership); `deliveryText` and
 * `aboutItemText` write it, `readOwnerReply` and `ownWordsOf` cut it off.
 *
 *     <today's lines, unchanged>
 *
 *     What you asked: <the question>
 *     The choices: Roses | Ferns (picked) | Both, half a can each | and 2 more
 *     [Nothing was answered: only a press on the item counts.]
 *     [Ferretry: these words pressed no button. ...]            <- the machine's own line, last of all (hung.ts)
 *
 * WHAT A FERRET WROTE (title, question, choice) goes in as ONE line each, and never as nothing: a stand-in says "(no text)". The writer never writes
 * what its own reader cannot read back.
 *
 * THE PERSON'S WORDS STAY WHOLE. When their own lines could be taken for ours (a line that opens one of our lines, our marker), they are written
 * behind ONE marker line that counts them: `(The owner's words, 123 letters, follow.)`. The reader takes exactly that many letters as the words,
 * whatever they hold, and looks for our part and our last line only after them. The marker never reaches a card.
 *
 * DEGRADE DIRECTION: the part is cut at the LAST opening line, and only when every line of its block reads whole; anything else is the words it
 * is, never cut. A blank line and more after the block are the person's own paragraphs (a burst: a reply and then a chat line).
 */
import { isNothingPressedLine } from './hung.ts';
import type { ReplyItem, ReplyQuestion } from './reply-item.ts';

const ASKED = 'What you asked: ';
const CHOICES = 'The choices: ';
export const NOTHING_ANSWERED = 'Nothing was answered';
export const NEEDS_PRESS = ': only a press on the item counts.';
/**
 * What a ferret does with words that go along with the item, or the items, that waited while they were written. It stands in the head, behind the titles, so a
 * computer that knows only the head of ONE item still reads every line of ours and takes none of it for the person's words.
 */
export const IF_THE_ANSWER =
  'it waited while they wrote this: if the words clearly answer it, act on them and settle it; if they are a wish of their own, they are no part of it, and what they lead to goes on an item of its own; if it is not clear, ask';
export const WHICH_ONE =
  'these all wait: if the words clearly answer one of them, act on them and settle it; if they are a wish of their own, they are no part of any of them, and what they lead to goes on an item of its own; if it is not clear, ask';
/** The same for one item that takes only a press: words are never its answer. Written ON the item, words say none of the three: they are about it. */
export const NO_ANSWER_TO_IT =
  'it waited while they wrote this: if the words are not about it, they are a wish of their own and no part of it, and what they lead to goes on an item of its own; only a press on it counts as its answer';
/** Every one of them a head may end with: today's, and those that stand in older messages. */
export const HEAD_TAILS: readonly string[] = [
  IF_THE_ANSWER,
  WHICH_ONE,
  NO_ANSWER_TO_IT,
  'if the words clearly answer this item, act on them and settle it; if they may be meant for something else, ask',
  'these all wait: if the words clearly answer one of them, act on them and settle it; if it is not clear which, ask',
];
/**
 * The same behind the title of an answer in the owner's own words: whether they were meant for the question is the ferret's to read. One that asked puts
 * its question again: the machine takes it back on the item only with a new last paragraph of `now`.
 */
export const ASKED_TAIL =
  'if the words answer it, also with something it did not offer, act on them; if they are a wish of their own, they are no part of it: what they lead to goes on an item of its own, and this question still waits: put it on this same item again with the same choices, and say in the last paragraph of now that it is still open; if it is not clear, ask';
/** The same on an item that asked nothing (a Got it): nothing of it comes back. */
export const TOLD_TAIL =
  'if the words are about it, act on them; if they are a wish of their own, they are no part of it: what they lead to goes on an item of its own; if it is not clear, ask';
export const ANSWER_TAILS: readonly string[] = [ASKED_TAIL, TOLD_TAIL];
/** Whether an item asks: a choice has choices, each question of a form is a field. */
export const asksOf = (item: ReplyItem): boolean =>
  item.questions.some(question => question.id !== undefined || question.choices.length > 0);
const PICKED = ' (picked)';
const CHOICE_SEPARATOR = ' | ';
/** What stands where a ferret wrote nothing (or only signs that are taken out): the reader would give up on an empty line. */
const NO_TEXT = '(no text)';

/** The longest question, the most choices, the longest choice shown; the rest is said as shortened. */
const MAX_QUESTION = 300;
const MAX_CHOICES = 12;
const MAX_CHOICE = 60;

const MORE = /^and ([1-9][0-9]*) more$/u;

/**
 * What a ferret wrote (a title, a question, a choice) as ONE line: every line break, control sign, direction sign and run of white space is one
 * space, so nothing of a ferret's can start a line that reads as the owner's answer.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control signs are exactly what is taken out
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\s]+/gu;
const oneLine = (text: string): string => text.replace(NOT_ONE_LINE, ' ').trim();
/** {@link oneLine}, and {@link NO_TEXT} when nothing is left. */
export const lineOf = (text: string): string => {
  const line = oneLine(text);
  return line === '' ? NO_TEXT : line;
};

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** A label that cannot be taken for the list's own marks: no ` | `, no `(picked)` of its own, and not the list's `and 3 more`. */
const labelOf = (label: string): string => {
  const plain = lineOf(label)
    .replace(/\s*\|\s*/gu, ' / ')
    .replace(/\(picked\)/giu, '(picked )')
    .trim();
  return clip(MORE.test(plain) ? `“${plain}”` : plain, MAX_CHOICE);
};

/**
 * The picks of one question: an old kind of ask joins several picks into one string (`a, b`), which is split here unless the whole is a choice's own id
 * (`Both, half a can each`).
 */
const picksOf = (question: ReplyQuestion, given: readonly string[]): readonly string[] =>
  given.flatMap(pick => (question.choices.some(choice => choice.id === pick) ? [pick] : pick.split(', ')));

/**
 * The lines for the questions of an item. `pickedBy` are the ids the person pressed (marked in words, `(picked)`): one list for an item that is one
 * question, or, for a form, what each question holds by its own id (a question that is a field is marked only by ITS field's value).
 */
export function askedLines(
  item: ReplyItem,
  pickedBy: readonly string[] | ((question: ReplyQuestion) => readonly string[]) = [],
): readonly string[] {
  return item.questions.flatMap((question: ReplyQuestion) => {
    const picked = picksOf(question, typeof pickedBy === 'function' ? pickedBy(question) : pickedBy);
    const lines = [`${ASKED}${clip(lineOf(question.question), MAX_QUESTION)}`];
    const all = question.choices;
    if (all.length === 0) return lines;
    const at = all.findIndex(choice => picked.includes(choice.id));
    // A pressed choice beyond the twelfth still stands in the list: the last place it has is the twelfth.
    const shown =
      all.length <= MAX_CHOICES
        ? all.map((choice, index) => ({ choice, index }))
        : [
            ...all
              .slice(0, at >= MAX_CHOICES ? MAX_CHOICES - 1 : MAX_CHOICES)
              .map((choice, index) => ({ choice, index })),
            ...(at >= MAX_CHOICES ? [{ choice: all[at] as (typeof all)[number], index: at }] : []),
          ];
    const entries = shown.map(({ choice }) => `${labelOf(choice.label)}${picked.includes(choice.id) ? PICKED : ''}`);
    const left = all.length - shown.length;
    if (left > 0) entries.push(`and ${left} more`);
    lines.push(`${CHOICES}${entries.join(CHOICE_SEPARATOR)}`);
    return lines;
  });
}

// ─── the marker that counts the person's words ──────────────────────────────────────────────────────────

/** A line that opens one of ours (a head, a line of the part, our last line, the marker): words holding one at a line start are written behind the marker. */
const OUR_LINE =
  /(?:^|\n)(?:The owner (?:answered|dismissed|wrote about) |What you asked: |The choices: |Nothing was answered|Ferretry: these words pressed no button\.|(?:In the message box: )?\(The owner's words, )/mu;
const MARKER = /(^|\n)(In the message box: )?\(The owner's words, ([1-9][0-9]*) letters, follow\.\)(?=\n|$)/u;

/** The person's words as they are written into a reply: whole, behind the marker only when their own lines could be taken for ours. */
export function fencedWords(words: string, before = ''): string {
  return OUR_LINE.test(words)
    ? `${before}(The owner's words, ${words.length} letters, follow.)\n${words}`
    : `${before}${words}`;
}

/** Where the person's counted words stand in a text: the marker's own place and the words `[from, to)`. */
interface Fence {
  /** Where the marker line starts (after its `In the message box: ` opening, when it has one). */
  readonly at: number;
  readonly from: number;
  readonly to: number;
  /** The count did not land on the end of the words: the marker goes and nothing is protected. */
  readonly lost?: true;
}

/**
 * The first marker in a text. When the words it counts end at a line end the count is trusted. When the text was changed on the way (a kept secret
 * masked, a line shortened, signs counted another way) the count does not land: the marker is still ours and comes out, but it counts nothing
 * (`to === from`, `lost`), and the text is read as it stands: our part is cut at its LAST opening line and nothing of a ferret's is the person's.
 */
function fenceOf(text: string): Fence | undefined {
  const found = MARKER.exec(text);
  if (found === null) return undefined;
  const end = found.index + found[0].length;
  const at = found.index + (found[1]?.length ?? 0) + (found[2]?.length ?? 0);
  if (text[end] !== '\n') return { at, from: end, to: end, lost: true };
  const from = end + 1;
  const to = from + Number(found[3]);
  if (to > text.length || (to < text.length && text[to] !== '\n')) return { at, from, to: from, lost: true };
  return { at, from, to };
}

/** The text without its marker line: the words as they stand. */
export const withoutFence = (text: string, fence: Fence | undefined): string =>
  fence === undefined ? text : text.slice(0, fence.at) + text.slice(fence.from);

// ─── reading ────────────────────────────────────────────────────────────────────────────────────────────

/** One question of the added part, read back. */
export interface AskedPart {
  readonly question: string;
  readonly choices: readonly { readonly label: string; readonly picked?: true }[];
  /** The number the list says it left out (`and 3 more`); absent when it shows them all. */
  readonly more?: number;
}

/** What was cut off the end of a text: the lines of the added part, read. */
export interface AddedPart {
  readonly asked: readonly AskedPart[];
  readonly nothingAnswered?: true;
  /** The press the text says is needed (`only a press on the item counts`). */
  readonly needsPress?: true;
}

/** The text of one reply, taken apart: our last line off the end, then our part (and the person's paragraphs after it), then what stands above. */
export interface Cut {
  /** Everything above our part, with the marker still in it. */
  readonly above: string;
  readonly part?: AddedPart;
  /** The person's own paragraphs that stand after our part (a burst's chat line after an answer). */
  readonly after?: string;
  /** The text after `above`: our part, what follows it, our last line. */
  readonly tail: string;
  readonly fence?: Fence;
}

/** Our last line off the end of a text, when the whole last line is what the machine writes and it stands after the counted words. */
const withoutOurLastLine = (text: string, protectedEnd: number): string => {
  const at = text.lastIndexOf('\n');
  if (at < 0 || at + 1 < protectedEnd || !isNothingPressedLine(text.slice(at + 1).trimEnd())) return text;
  return text.slice(0, at);
};

/**
 * Cuts one reply apart. Our last line comes off first, then our part: the LAST line that opens one, after a blank line, whose block (to the next
 * blank line) reads whole; nothing before the counted words is looked at. Anything else: nothing is cut and `above` is the whole text.
 */
export function cutAddedPart(text: string): Cut {
  const fence = fenceOf(text);
  const body = withoutOurLastLine(text, fence?.to ?? 0);
  const lines = body.split('\n');
  const offsets: number[] = [];
  for (let at = 0, offset = 0; at < lines.length; at += 1) {
    offsets.push(offset);
    offset += (lines[at] as string).length + 1;
  }
  for (let at = lines.length - 1; at >= 1; at -= 1) {
    const line = lines[at] as string;
    // A box or a transcript may smooth a line's end (`\r\n`, trailing spaces): none of our lines ends in white space, so it is not looked at.
    if (!(line.startsWith(ASKED) || line.startsWith(NOTHING_ANSWERED)) || (lines[at - 1] as string).trim() !== '')
      continue;
    if ((offsets[at] as number) < (fence?.to ?? 0)) break;
    let end = at;
    while (end < lines.length && (lines[end] as string).trim() !== '') end += 1;
    const block = lines.slice(at, end).map(each => each.trimEnd());
    // The machine's own line stands under our part, and a reply of a burst may be followed by another message: the line ends its block, whole, and is ours.
    if (block.length > 1 && isNothingPressedLine(block[block.length - 1] as string)) block.pop();
    const part = readPart(block);
    if (part === undefined) continue;
    const above = lines.slice(0, at - 1).join('\n');
    const after = end < lines.length ? lines.slice(end + 1).join('\n') : '';
    return {
      above,
      part,
      ...(after === '' ? {} : { after }),
      tail: text.slice(above.length),
      ...(fence === undefined ? {} : { fence }),
    };
  }
  return { above: body, tail: text.slice(body.length), ...(fence === undefined ? {} : { fence }) };
}

function readPart(lines: readonly string[]): AddedPart | undefined {
  const asked: AskedPart[] = [];
  let nothing: true | undefined;
  let needsPress: true | undefined;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] as string;
    if (nothing !== undefined) return undefined;
    if (line.startsWith(ASKED)) {
      const question = line.slice(ASKED.length);
      if (question === '') return undefined;
      const next = lines[at + 1];
      if (next?.startsWith(CHOICES)) {
        const choices = readChoices(next.slice(CHOICES.length));
        if (choices === undefined) return undefined;
        asked.push({ question, ...choices });
        at += 1;
      } else asked.push({ question, choices: [] });
      continue;
    }
    if (line === `${NOTHING_ANSWERED}.` || line === `${NOTHING_ANSWERED}${NEEDS_PRESS}`) {
      nothing = true;
      if (line !== `${NOTHING_ANSWERED}.`) needsPress = true;
      continue;
    }
    return undefined;
  }
  return {
    asked,
    ...(nothing === undefined ? {} : { nothingAnswered: nothing }),
    ...(needsPress === undefined ? {} : { needsPress }),
  };
}

function readChoices(list: string): Pick<AskedPart, 'choices' | 'more'> | undefined {
  if (list === '') return undefined;
  const entries = list.split(CHOICE_SEPARATOR);
  let more: number | undefined;
  const choices: { label: string; picked?: true }[] = [];
  for (const [at, entry] of entries.entries()) {
    const left = MORE.exec(entry);
    if (left !== null && at === entries.length - 1 && at > 0) {
      more = Number(left[1]);
      continue;
    }
    const picked = entry.endsWith(PICKED);
    const label = picked ? entry.slice(0, -PICKED.length) : entry;
    if (label === '') return undefined;
    choices.push(picked ? { label, picked: true } : { label });
  }
  return { choices, ...(more === undefined ? {} : { more }) };
}

// ─── the list of files the machine puts at the very end ───────────────────────────────────────────────────

/**
 * The heading of the list the mailbox writes UNDER a message that has files (`ATTACHED_FILES` in core-mailbox's turn-handoff.ts, which owns it: this contract
 * may not import the mailbox, so a test in the conversation plugin pins the two to the same words). The list is the machine's, never a word of the owner's.
 */
export const FILE_LIST_HEADING = '\n\nAttached files — open them from these paths:\n';

/** A text with the list of files at its very end taken off, and that list as it stood (every line of it `- path (type)…`; anything else is no list). */
export function splitFileList(text: string): { readonly bare: string; readonly list: string } {
  const at = text.lastIndexOf(FILE_LIST_HEADING);
  if (at < 0) return { bare: text, list: '' };
  const lines = text
    .slice(at + FILE_LIST_HEADING.length)
    .replace(/\n+$/u, '')
    .split('\n');
  if (lines.some(line => !line.startsWith('- '))) return { bare: text, list: '' };
  return { bare: text.slice(0, at), list: text.slice(at) };
}

// ─── a text that is not one reply ───────────────────────────────────────────────────────────────────────

/** Every counted stretch of the person's words in a text (a burst holds several), each with the marker line that counts it. */
function fenceRegions(
  text: string,
): readonly { readonly at: number; readonly from: number; readonly to: number; readonly prefix: string }[] {
  const found: { at: number; from: number; to: number; prefix: string }[] = [];
  const marker = new RegExp(MARKER.source, 'gu');
  let next = 0;
  for (;;) {
    marker.lastIndex = next;
    const one = marker.exec(text);
    if (one === null) break;
    const end = one.index + one[0].length;
    const from = end + 1;
    const to = from + Number(one[3]);
    next = end;
    if (text[end] !== '\n' || to > text.length || (to < text.length && text[to] !== '\n')) continue;
    found.push({ at: one.index + (one[1]?.length ?? 0) + (one[2]?.length ?? 0), from, to, prefix: one[2] ?? '' });
    next = to;
  }
  return found;
}

/**
 * A text with every block of ours taken out wherever it stands, and our last lines, and the markers: for a joined text of several messages that is not
 * one reply (a chat line, an answer, a chat line), where our part stands in the MIDDLE. What stays is the person's or someone else's, never a
 * ferret's question or choice. The person's counted words are kept as they are.
 */
export function withoutOurParts(whole: string): string {
  const bare = splitFileList(whole).bare;
  const text = bare.includes('\r') ? bare.replace(/\r\n/gu, '\n') : bare;
  const regions = fenceRegions(text);
  const inside = (at: number): boolean => regions.some(region => at >= region.at && at < region.to);
  const kept: string[] = [];
  let offset = 0;
  for (const paragraph of text.split('\n\n')) {
    const start = offset;
    offset += paragraph.length + 2;
    if (inside(start)) {
      kept.push(paragraph);
      continue;
    }
    const lines: string[] = [];
    let at = start;
    let prefix = '';
    for (const line of paragraph.split('\n')) {
      const here = at;
      at += line.length + 1;
      // The marker line is ours: it goes, and its words stand as they are (the opening of a form's box line stays in front of them).
      const lead = line.startsWith('In the message box: ') ? 'In the message box: '.length : 0;
      const region = regions.find(each => each.at === here + lead);
      if (region !== undefined) {
        prefix = region.prefix;
        continue;
      }
      if (!inside(here) && isNothingPressedLine(line)) continue;
      lines.push(`${prefix}${line}`);
      prefix = '';
    }
    const first = lines[0] ?? '';
    if ((first.startsWith(ASKED) || first.startsWith(NOTHING_ANSWERED)) && readPart(lines) !== undefined) continue;
    if (lines.length > 0) kept.push(lines.join('\n'));
  }
  return kept.join('\n\n');
}
