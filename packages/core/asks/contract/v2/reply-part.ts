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
 *
 * DEGRADE DIRECTION: the part is cut at the LAST opening line, and only when every line below it reads whole; anything else is the words it is,
 * never cut. A person's own line that looks like one of these is written with a space in front of it (`escapeWords`), so the machine's part is
 * always the last and the only one at the start of a line.
 */
import type { ReplyItem, ReplyQuestion } from './reply-item.ts';

export const ASKED = 'What you asked: ';
export const CHOICES = 'The choices: ';
export const NOTHING_ANSWERED = 'Nothing was answered';
export const NEEDS_PRESS = ': only a press on the item counts.';
export const PICKED = ' (picked)';
export const CHOICE_SEPARATOR = ' | ';

/** The longest question, the most choices, the longest choice shown; the rest is said as shortened. */
export const MAX_QUESTION = 300;
export const MAX_CHOICES = 12;
export const MAX_CHOICE = 60;

const MORE = /^and ([1-9][0-9]*) more$/u;

/**
 * What a ferret wrote (a title, a question, a choice) as ONE line: every line break, control sign and run of white space is one space, so nothing
 * of a ferret's can start a line that reads as the owner's answer.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control signs are exactly what is taken out
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\s]+/gu;
export const oneLine = (text: string): string => text.replace(NOT_ONE_LINE, ' ').trim();

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** A label that cannot be taken for the list's own marks: no ` | `, and no `(picked)` of its own. */
const labelOf = (label: string): string =>
  clip(
    oneLine(label)
      .replace(/\s*\|\s*/gu, ' / ')
      .replace(/\(picked\)/giu, '(picked )'),
    MAX_CHOICE,
  );

/** The lines for the questions of an item; `picked` are the ids the person pressed (marked in words, `(picked)`). */
export function askedLines(item: ReplyItem, picked: readonly string[] = []): readonly string[] {
  return item.questions.flatMap((question: ReplyQuestion) => {
    const lines = [`${ASKED}${clip(oneLine(question.question), MAX_QUESTION)}`];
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

/** Said as the very last line after the owner's words when those words could be taken for our part: the reader then cuts nothing. */
export const END_OF_WORDS = "(End of the owner's words.)";

/**
 * The owner's words as they are written into a reply: WHOLE, never changed. Only when their tail would read as our added part (a person who typed
 * our lines) one closing line is put after them, which makes the machine's part below it, or nothing, the last: the reader cuts nothing there.
 */
export function sealWords(words: string): string {
  return cutAddedPart(words).part === undefined ? words : `${words}\n\n${END_OF_WORDS}`;
}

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

/**
 * Cuts the added part off the end of `text`: the text above it (the lines of today, the person's words) and the part itself. Cut at the LAST
 * line that opens one (`What you asked:`, or `Nothing was answered` when nothing was asked), after a blank line, and ONLY when every line below
 * it is one of ours, in order. Anything else: nothing is cut, `above` is the whole text.
 */
export function cutAddedPart(text: string): {
  readonly above: string;
  readonly part?: AddedPart;
  /** What stands after `above` in the text: the seal, if there is one, and the part. Empty when nothing was cut. */
  readonly tail: string;
} {
  const cut = cutOff(text);
  return { ...cut, tail: text.slice(cut.above.length) };
}

function cutOff(text: string): { readonly above: string; readonly part?: AddedPart } {
  const lines = text.split('\n');
  // A text the owner's words end in a seal: those words are whole, nothing of them is cut.
  if (lines.at(-1) === END_OF_WORDS && lines.at(-2) === '') return { above: unsealed(lines.slice(0, -2).join('\n')) };
  // The LAST opening line whose tail reads whole.
  for (let at = lines.length - 1; at >= 1; at -= 1) {
    const line = lines[at] as string;
    if (!(line.startsWith(ASKED) || line.startsWith(NOTHING_ANSWERED)) || lines[at - 1] !== '') continue;
    const part = readPart(lines.slice(at));
    if (part !== undefined) return { above: unsealed(lines.slice(0, at - 1).join('\n')), part };
  }
  return { above: text };
}

/** The words above the part, without the seal that stood between them and it. */
const unsealed = (above: string): string =>
  above.endsWith(`\n\n${END_OF_WORDS}`) ? above.slice(0, -(END_OF_WORDS.length + 2)) : above;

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
