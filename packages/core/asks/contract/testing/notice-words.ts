import { FERRET_ID_SHAPE, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH } from '../v2/notice-words.ts';
import { MAX_TITLE, MAX_WHY } from '../v2/input.ts';

/** What a notice says, as far as its words are checked. */
export interface CheckedWords {
  readonly title: string;
  readonly why: string;
  readonly context?: string | undefined;
  readonly howToResolve?: string | undefined;
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu;
/** A commit or a digest: hex of seven or more with both a letter and a digit. */
const HEX = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/u;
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

/** Words a title or a second line never needs: a plain one says it. The details may name the exact screen or setting. */
const PLAIN_WORD_EXISTS = ['prompt', 'inbox', 'hook'] as const;

/** A context the app reads as data and draws itself (the evening sign-in list): not words. */
const isJson = (text: string | undefined): boolean => /^\s*\{[\s\S]*\}\s*$/u.test(text ?? '');

const outsideBackticks = (text: string): string => text.replaceAll(/`[^`]*`/gu, ' ');

const idIn = (text: string): string | undefined =>
  (FERRET_ID_SHAPE.exec(text) ?? UUID.exec(text) ?? HEX.exec(text))?.[0];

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
  const named = idIn(words.title);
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
    const id = name === 'title' ? undefined : idIn(plain);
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
      if (new RegExp(`\\b${word}s?\\b`, 'iu').test(outsideBackticks(text)))
        faults.push(`${name} says "${word}": use a plain word`);
  return faults;
}

/** Throws what is wrong with a notice's words. {@link StubAsksV2} runs it on every raise a daemon part makes. */
export function checkNoticeWords(words: CheckedWords): void {
  const faults = noticeWordFaults(words);
  if (faults.length > 0)
    throw new Error(`the notice "${words.title}" is not understandable:\n- ${faults.join('\n- ')}`);
}
