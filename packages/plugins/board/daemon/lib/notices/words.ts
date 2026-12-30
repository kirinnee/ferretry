/** What a ferret reads about the pull requests that wait for it (one message for all of them, and the two ways to answer), and what the owner reads. */
import { clipAtWord, NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { zonedWords } from '@ferretry/std';
import { type NoticeStep, type PullNotice, prUrlParts } from '../../../contract/index.ts';

/** How many notices one message names. */
const NAMED_AT_ONCE = 10;

/** One notice in a message, and why this ferret reads it. `of`: the ferret that did not take it, for its lead. */
export interface ToldLine {
  readonly notice: PullNotice;
  readonly step: Exclude<NoticeStep, 'owner'>;
  readonly of?: string;
}

const REASONS: Readonly<Record<ToldLine['step'], (of: string) => string>> = {
  first: () => '',
  again: () => ' (told before, not taken yet)',
  lead: of => ` (your ferret ${of} was told and did not take it: it is yours now, or ask what holds it)`,
};

/** What is true, with the address of the pull request, once. */
const withAddress = ({ line, url }: Pick<PullNotice, 'line' | 'url'>): string =>
  line.includes(url) ? line : `${line} ${url}`;

const lineOf = ({ notice, step, of }: ToldLine): string =>
  `- ${String(notice.n)}: ${withAddress(notice)}${REASONS[step](of ?? 'below you')}`;

export const noticeMessage = (lines: readonly ToldLine[], bin: string): string => {
  const named = lines.slice(0, NAMED_AT_ONCE);
  const numbers = named.map(each => String(each.notice.n));
  const hidden = lines.length - named.length;
  const isNews = lines.every(each => each.notice.once === true);
  return [
    isNews ? 'News about pull requests:' : 'Pull requests that wait for you:',
    ...named.map(lineOf),
    ...(hidden > 0 ? [`…and ${String(hidden)} more: \`${bin} notice ls\`.`] : []),
    isNews
      ? `Say that you have read it: \`${bin} notice take ${numbers.join(' ')}\`.`
      : `Say that you have it: \`${bin} notice take ${numbers.join(' ')}\`, and do it: once it is done, the notice ends by itself. To wait on purpose: \`${bin} notice wait ${numbers[0] ?? ''} --until 2h --why "..."\`.`,
  ].join('\n');
};

/** What is so, for the owner. */
const FOR_OWNER: Readonly<Record<PullNotice['state'], string>> = {
  red: 'has red checks',
  changes: 'has a review that asks for changes',
  conflict: 'can not be merged until its branch is brought up to date',
  green: 'is not merged yet',
  hangs: 'has checks that do not end',
  'no-checks': 'has no checks, though others of its repository have some',
  merged: 'is merged, and its task was not moved on',
  closed: 'was closed without a merge, and its task is still open',
  'owner-merge': 'waits for its merge',
  review: 'has a new review',
  comment: 'has a new comment',
};
const TITLE_LENGTH = 60;
/** The owner reads every time in this zone. */
const OWNER_ZONE = 'America/Los_Angeles';

const pullName = (url: string): string => {
  const parts = prUrlParts(url);
  return parts === null ? 'A pull request' : `Pull request ${String(parts.number)} of ${parts.repo}`;
};

/** The ferret that was told last and did not answer; absent when none was left to tell. */
export interface LastTold {
  readonly name: string;
  readonly at: string;
}

/** The most a ferret's name takes in a title, so the number of the pull request always has room. */
const TOLD_NAME_LENGTH = 18;
/** The most a pull request takes in the title of a list of several things. */
const LISTED_NAME_LENGTH = 24;

/** A pull request in a title: its number, and its repository where that fits whole. The line under it is the link with the full name. */
export const pullInTitle = (url: string, room = LISTED_NAME_LENGTH): string => {
  const parts = prUrlParts(url);
  if (parts === null) return 'A pull request';
  const number = `PR ${String(parts.number)}`;
  const named = `${number} of ${parts.repo.split('/').at(-1) ?? parts.repo}`;
  return named.length <= room ? named : number;
};

/** The pull request nobody takes, as a title. */
export const ownerTitle = (url: string, told: LastTold | undefined): string => {
  const ending =
    told === undefined
      ? ' waits: no ferret has it'
      : ` waits: ${clipAtWord(told.name, TOLD_NAME_LENGTH)} does not answer`;
  return `${pullInTitle(url, NOTICE_TITLE_LENGTH - ending.length)}${ending}`;
};

/** One line for the owner: the pull request as a link and its task by the title. No id and no command: those are the ferret's words. */
export const ownerLine = (
  { url, state, since, openedAt }: Pick<PullNotice, 'url' | 'state' | 'since' | 'openedAt'>,
  {
    title,
    story,
    told,
  }: {
    readonly title: string | undefined;
    readonly story: 'nobody' | 'again' | undefined;
    readonly told?: LastTold | undefined;
  },
): string => {
  const name = pullName(url);
  const task = title === undefined ? '' : ` for “${clipAtWord(title, TITLE_LENGTH)}”`;
  const line = `[${name}](${url})${task} ${FOR_OWNER[state]}`;
  if (story === 'nobody')
    return told === undefined
      ? `${line}. There is no ferret left that could take it.`
      : `${line}. ${told.name === 'its ferret' ? 'Its ferret' : told.name} was told on ${zonedWords(Date.parse(told.at), OWNER_ZONE, true)} and has not answered.`;
  if (story === undefined) return `${line}.`;
  const began = zonedWords(Date.parse(since ?? openedAt), OWNER_ZONE, true);
  return `${line}. It has been so since ${began}, and its ferret has taken it at least four times.`;
};

/** The last sentence of a line nobody took: who was told and when, or that nobody is left; the first form is the one of builds before the name stood in it. */
const TOLD =
  /\. (?:Whoever leads it was told and did not take it|There is no ferret left that could take it|\S.* was told on .* and has not answered)\.$/u;

/** A line without what changes while the matter stays the same: the title of its task, and which ferret was told last. */
export const lineAsRead = (line: string): string => line.replace(/ for “.*”/u, '').replace(TOLD, '.');
