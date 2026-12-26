import { idInWords, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH } from '../v2/notice-words.ts';
import { MAX_TITLE, MAX_WHY } from '../v2/input.ts';

/** What a notice says, as far as its words are checked. */
export interface CheckedWords {
  readonly title: string;
  readonly why: string;
  readonly context?: string | undefined;
  readonly howToResolve?: string | undefined;
}

const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;

/** Words of the code, not of the owner. Checked outside backticks (a command is written as it is typed) and never within a name (`my-wrapper`). */
const OUR_WORDS = [
  'harness',
  'episode',
  'wrapper',
  'trigger',
  'login could take it',
  'raise key',
  'autoMove',
  'login_ended',
] as const;

/** Words a title or a second line never needs: a plain one says it. The details may name the exact screen or setting, and a name that holds one (`hooks-demo`, `hooks.json`) is a name. */
const PLAIN_WORD_EXISTS = ['prompt', 'inbox', 'hook'] as const;

/** A context the app reads as data and draws itself (the evening sign-in list): not words. */
const isJson = (text: string | undefined): boolean => /^\s*\{[\s\S]*\}\s*$/u.test(text ?? '');

const outsideBackticks = (text: string): string => text.replaceAll(/`[^`]*`/gu, ' ');

/**
 * What is wrong with the words of a notice, in sentences; empty when nothing is. The rules are in `v2/notice-words.ts`.
 *
 * A text that fills its cap to the last character was cut there, wherever that fell: `clipAtWord` ends in `…` and is no fault.
 */
export function noticeWordFaults(words: CheckedWords): readonly string[] {
  const faults: string[] = [];
  const line = words.why.split('\n', 1)[0] ?? '';
  if (words.title.length > NOTICE_TITLE_LENGTH)
    faults.push(`the title is ${words.title.length} characters, at most ${NOTICE_TITLE_LENGTH}: "${words.title}"`);
  const named = idInWords(words.title);
  if (named !== undefined) faults.push(`the title holds an id ("${named}"): name the ferret or the thing`);
  if (words.title.includes('`')) faults.push('the title holds a backtick: a command belongs in the details');
  if (line.length > NOTICE_LINE_LENGTH)
    faults.push(`the first line of why is ${line.length} characters, at most ${NOTICE_LINE_LENGTH}: "${line}"`);
  for (const [name, text, cap] of [
    ['title', words.title, MAX_TITLE],
    ['why', words.why, MAX_WHY],
    ['context', isJson(words.context) ? '' : (words.context ?? ''), undefined],
    ['howToResolve', words.howToResolve ?? '', MAX_WHY],
  ] as const) {
    if (cap !== undefined && text.length === cap && !text.endsWith('…')) faults.push(`${name} was cut at its cap`);
    const plain = outsideBackticks(text);
    const id = name === 'title' ? undefined : idInWords(plain);
    if (id !== undefined) faults.push(`${name} holds an id outside backticks ("${id}")`);
    const time = ISO_TIME.exec(plain)?.[0];
    if (time !== undefined)
      faults.push(`${name} holds a machine time ("${time}"): say it in the owner's zone, with the day`);
    for (const word of OUR_WORDS)
      if (new RegExp(`(?<![\\w-])${word}`, 'iu').test(plain)) faults.push(`${name} says "${word}", a word of ours`);
  }
  for (const [name, text] of [
    ['title', words.title],
    ['the first line of why', line],
  ] as const)
    for (const word of PLAIN_WORD_EXISTS)
      if (new RegExp(`(?<![\\w./-])${word}s?(?![\\w/-]|\\.\\w)`, 'iu').test(outsideBackticks(text)))
        faults.push(`${name} says "${word}": use a plain word`);
  return faults;
}

/** Throws what is wrong with a notice's words. {@link StubAsksV2} runs it on every raise a daemon part makes. */
export function checkNoticeWords(words: CheckedWords): void {
  const faults = noticeWordFaults(words);
  if (faults.length > 0)
    throw new Error(`the notice "${words.title}" is not understandable:\n- ${faults.join('\n- ')}`);
}

/** What the program never says on an item about a task: the item links the task, so its title names it, and the presses are the way to answer. */
const NOT_ON_AN_ITEM: readonly (readonly [string, RegExp])[] = [
  ['the id of a task or an ask', /(?<![\w-])[&^]?[A-Z][1-9]\d*(?![\w-])/u],
  ['a command', /(?<![\w-])fy [a-z]/u],
  ['a path', /(?:^|[\s`"'(])(?:~|\.{1,2})?\/[\w.~-]|[\w.-]+\/[\w./-]*\.[a-z]{1,6}\b|`[^`\s]*\/[^`\s]*`/u],
  ['a file name', /(?<![\w/-])[\w-]+\.(?:[cm]?[jt]sx?|jsonl?|ya?ml|md|sh|toml|css|html|sqlite|lock)\b/u],
];

/** The words of an item by the place they stand in: every one the owner reads, and what follows a press too. */
export type ItemTexts = Readonly<Record<string, string | undefined>>;

/**
 * What is wrong with the words of an item the program raises about a task, in sentences. It is stricter than {@link noticeWordFaults}: no id, no
 * command, no path and no file name anywhere, in backticks or not. The task's own title is a person's or a ferret's, so a test gives it a plain one.
 */
export const itemWordFaults = (texts: ItemTexts): readonly string[] =>
  Object.entries(texts).flatMap(([place, text]) => {
    const said = NOT_ON_AN_ITEM.flatMap(([what, pattern]) => {
      const found = pattern.exec(text ?? '')?.[0].trim();
      return found === undefined ? [] : [`${place} holds ${what} ("${found}")`];
    });
    const id = idInWords(text ?? '');
    return id === undefined ? said : [...said, `${place} holds an id ("${id}")`];
  });

/** Throws what {@link itemWordFaults} finds. The rigs of the Board's and Loops' tests run it on EVERY item that is raised in them. */
export function checkItemWords(texts: ItemTexts): void {
  const faults = itemWordFaults(texts);
  if (faults.length > 0)
    throw new Error(`the item "${texts.title}" is not in the owner's words:\n- ${faults.join('\n- ')}`);
}

/** The parts of an agenda item that hold words. */
interface WordedAgenda {
  readonly title: string;
  readonly premise: string;
  readonly context?: string | undefined;
  readonly whereWeAre: string;
  readonly rounds: readonly {
    readonly after?: string | undefined;
    readonly action: {
      readonly type: string;
      readonly why?: string | undefined;
      readonly options?:
        | readonly { readonly label?: string | undefined; readonly detail?: string | undefined }[]
        | undefined;
    };
  }[];
}

/** Every text of an agenda item, by its place. */
export const agendaTexts = (agenda: WordedAgenda): ItemTexts => ({
  title: agenda.title,
  premise: agenda.premise,
  context: agenda.context,
  'where we are': agenda.whereWeAre,
  ...Object.fromEntries(
    agenda.rounds.flatMap(({ after, action }, round) => [
      [`after (${String(round + 1)})`, after],
      [`why (${String(round + 1)})`, action.why],
      ...(action.options ?? []).map((option, nth) => [
        `press ${String(nth + 1)} (${String(round + 1)})`,
        `${option.label ?? ''} ${option.detail ?? ''}`,
      ]),
    ]),
  ),
});
