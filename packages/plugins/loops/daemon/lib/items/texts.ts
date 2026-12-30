/**
 * THE WORDS OF LOOPS' OWNER ITEMS (pure). An item is a PICTURE of a waiting watch: the card the app draws reads the
 * live state, and these words are what an app without the card (or with Loops blocked) shows. They say what is asked, and no command and no
 * id: the task is named by its title, and the card itself shows what to type where its buttons cannot be used.
 */
import { SHOWN_COMMANDS } from '../../../contract/shown-commands.ts';
import { WATCH_ITEM_HEAD } from '../../../contract/ask-keys.ts';
import { clipAtWord, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';

export interface WatchItemFacts {
  /** The task's own title, when the Board gave it. */
  readonly taskTitle?: string | undefined;
  /** What the task's ferret wrote it is for. */
  readonly purpose?: string | undefined;
}

/** Every sign that is read as a double quotation mark. */
const QUOTES = /[“”„‟«»"″‴‶‷＂〝〞〟❝❞ˮ˝ʺ״🙶🙷🙸]/gu;
/** Every sign that is read as a single one. Some of them count as LETTERS ("ʼ"), so all are made one sign before {@link SINGLES} looks for letters. */
const ANY_SINGLE = /['‘‚‛′‵´＇ʹʻʼʽʾʿˈˊˋ՚׳Ꞌꞌ]/gu;
/**
 * A single one stays only between two letters ("can’t"): two of them look like a double one, and Markdown may take away what stands between them when it draws
 * ("’_’_"). So no two can ever meet.
 */
const SINGLES = /(?<!\p{L})’|’(?!\p{L})/gu;
/**
 * A ferret's words as one line of plain words, so that nothing in them can leave the quotation they stand in, start a heading or hide a link. They are
 * drawn as Markdown, where "&#8221;" is a quotation mark too: so an "&" is written out as a word, before any other sign goes.
 */
const plainWords = (text: string): string =>
  text
    .replace(/&/gu, ' and ')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ')
    // The signs nobody sees go as well: some of them count as letters ("\u3164"), and two marks around one look like a pair.
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}`*<>[\]|\\]/gu, '')
    .replace(QUOTES, '')
    .replace(ANY_SINGLE, '’')
    .replace(SINGLES, '')
    .replace(/^[\s#>+-]+/u, '')
    .replace(/ {2,}/gu, ' ')
    .trim();

/** "Approve a watch: <task title>", the title cut at a word; the plain sentence when there is none. */
export const watchItemTitle = (taskTitle: string | undefined): string => {
  const title = plainWords(taskTitle ?? '');
  return title === ''
    ? 'A watch waits for your approval'
    : `${WATCH_ITEM_HEAD}${clipAtWord(title, NOTICE_TITLE_LENGTH - WATCH_ITEM_HEAD.length)}`;
};

/** The first line: what is asked. */
export const watchItemWhy = (github = false): string =>
  github
    ? 'A ferret asks to read a pull request on GitHub through your account. Nothing is read until you approve it.'
    : 'A ferret asks to run a check on this machine. Nothing runs until you approve it.';

/** The most of a ferret's own words that stand on the item. */
const PURPOSE_LENGTH = 240;
/** The first two sentences. */
const opening = (text: string): string => /^[\s\S]*?[.!?](?=\s|$)(?:\s[\s\S]*?[.!?](?=\s|$))?/u.exec(text)?.[0] ?? text;

/** The context, read before anything is asked: which task, and what for in its ferret's own words, marked as such. */
export const watchItemContext = ({ taskTitle, purpose }: WatchItemFacts): string => {
  const title = plainWords(taskTitle ?? '');
  const words = clipAtWord(opening(plainWords(purpose ?? '')), PURPOSE_LENGTH);
  const task = title === '' ? 'It is for a task without a title.' : `It is for the task “${title}”.`;
  return `${task} ${words === '' ? 'Its ferret did not write what for.' : `What for, in the ferret’s words: “${words}”`}`;
};

/** What a lead is told when its watch's item closes, by how it ended. */
/** The quiet line of a watch its ferret started for itself (point 176): what it looks at, how often, until when. Stop is the card's button. */
export const aloneItemTitle = (taskTitle: string | undefined): string => {
  const title = plainWords(taskTitle ?? '');
  return title === ''
    ? 'A ferret started a watch on its own'
    : `A watch started: ${clipAtWord(title, NOTICE_TITLE_LENGTH - 17)}`;
};
export const aloneItemWhy = (): string =>
  'Its ferret may run this on its own, so nobody was asked. Stop ends it with one press.';
export const aloneItemContext = (facts: {
  readonly everySec: number;
  readonly until: string | undefined;
  readonly github?: boolean;
}): string =>
  [
    facts.github === true
      ? 'Its check reads a pull request on GitHub through your account. What it reads is shown below.'
      : 'Its check runs on this machine. What it runs is shown below.',
    `How often: every ${String(facts.everySec)} seconds.`,
    facts.until === undefined
      ? 'Until: stopped.'
      : `Until: ${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse(facts.until))} Pacific.`,
  ].join('\n');
/** Why the quiet line closes: the watch is over (stopped, ended, or no longer on its own). */
export const aloneOverWords = (): string => 'The watch is over.';

export const watchClosedWords = (task: string, how: 'approved' | 'withdrawn' | 'superseded', alone = false): string =>
  how === 'approved' && alone
    ? `${task}: your watch runs on its own (your own mode runs it unasked); nobody was asked, and the owner can stop it with one press.`
    : how === 'approved'
      ? `${task}: your watch is approved by the owner and runs now.`
      : how === 'withdrawn'
        ? `${task}: your watch is stopped (the owner does not need it, or it ended); nothing runs.`
        : `${task}: your watch changed (another command, lead or folder, or a new start) and needs a new yes: a new item asks the owner.`;

/** Why a watch's item closes when the watch changed and a new item asks about the new one: the sentence the item carries. */
export const watchChangedWords = (): string =>
  'This watch changed (another command, lead or folder), so a new item asks about the new one.';

/** Why a watch's item closes when its task ended: the sentence the item carries, nothing is sent to anybody. */
export const watchEndedWithTaskWords = (stage: 'dropped' | 'done' | 'superseded'): string =>
  `The task was ${stage}, so the watch ended.`;

/** Said to the owner when something answers an item through the generic path: the item stays, and what he typed is kept in the sentence. */
export const refusedAnswerWords = (typed: string | undefined, sentTo: string | undefined): string =>
  `${typed === undefined ? '' : `Your words${sentTo === undefined ? '' : ` were sent to ${sentTo}`}: “${typed}”. `}This item is answered with its own buttons; nothing was approved or changed.`;

/** Told to the lead of a loop an earlier build stopped and asked the owner about: that question is over, and the lead decides. */
export const stopAskOverWords = (task: string): string =>
  `${task}: nobody is asked any more about its loop that stopped, so wait for no answer. The task stays where it is: you decide (more rounds, a new plan, or drop it). Read them: ${SHOWN_COMMANDS.roundShow(task)}`;

/** Said when he answers such a question while nobody leads the task: the item stays until he puts it away. */
export const stopAskAnsweredWords = (): string =>
  'Nobody leads this task now, so no ferret can take an answer. Press Not needed, or start a ferret on the task.';

/** The fewest characters of the task's own title worth telling (an ellipsis and a word or two). */
const MIN_TITLE_ROOM = 12;

/**
 * "<task title><tail>": the task named by its own title (never its id), cut at a word so the whole is at most a title's length; `plain`
 * (the sentence that names no task) when the Board gave no title. An owner who reads only the agenda cannot tell "A task has stopped
 * moving" from the next one; the title tells him which.
 */
export const titledItem = (taskTitle: string | undefined, tail: string, plain: string): string => {
  // A tail that leaves almost no room (a long callsign in it) would leave a title that names nothing: the plain sentence then.
  const room = NOTICE_TITLE_LENGTH - tail.length;
  return taskTitle === undefined || taskTitle.trim() === '' || room < MIN_TITLE_ROOM
    ? plain
    : `${clipAtWord(taskTitle, room)}${tail}`;
};
