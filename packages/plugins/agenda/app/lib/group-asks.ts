/**
 * THE GROUPS OF THE AGENDA (PLAN §8): what needs you, what a ferret wrote on an item you answered, what waits on a ferret, what you put off,
 * and what is only to be read.
 * A pure function of the rows one Find page holds; the page's order (urgent first, then newest) is each group's order.
 *
 * - **Needs you**: an open ask on the owner's turn, so everything that waits for a press of theirs, a Got it too: the questions first, the Got
 *   its after them. A notice is one unless the machine says that it only tells or was there before notices counted (`noticeAs`).
 * - **New answers**: an agenda item the owner answered and its ferret has written on since (open, not on the owner's turn). It asks for
 *   nothing, so it never counts as "needs you".
 * - **Waiting on a ferret**: an ask of the older kinds resting on its ferret's turn ("Need more info").
 * - **Later**: an ask the owner put off (nobody's turn until it returns).
 * - **For your information**: a notice that asks for nothing. One the owner has seen stands in no open list: Done holds it.
 *
 * A TOPIC stands in none (owner, 25 Dec 2026: "topic is not an agenda … it doesn't ask for anything"): it is in no list and in no number.
 */

import { WARDEN_RAISER } from '@ferretry/core-asks/contract/v2';
import type { AskRow } from '../../contract/index.ts';

const GROUP_IDS = ['needs-you', 'answers', 'waiting', 'later', 'info'] as const;
export type GroupId = (typeof GROUP_IDS)[number];

const GROUP_TITLES: Readonly<Record<GroupId, string>> = {
  'needs-you': 'Needs you',
  answers: 'New answers',
  waiting: 'Waiting on a ferret',
  later: 'Later',
  info: 'For your information',
};

export interface AskGroup {
  readonly id: GroupId;
  readonly title: string;
  readonly rows: readonly AskRow[];
}

/**
 * An agenda item the owner answered, open again only because its ferret wrote something on it: a RESULT to read, which asks nothing (its round is a Got it).
 * One that waits on its ferret and still asks something is one he wrote about, or asked something back on: nobody has answered it, and it is not a result.
 */
export const hasNewAnswer = (row: Pick<AskRow, 'type' | 'waiting' | 'gotIt'>): boolean =>
  row.type === 'agenda' && row.waiting === 'ferret' && row.gotIt !== undefined;

/** The group one open row belongs to; none for a topic, which asks for nothing. */
export const groupOf = (row: Pick<AskRow, 'type' | 'waiting' | 'noticeAs' | 'gotIt'>): GroupId | undefined => {
  if (row.type === 'topic' || row.noticeAs === 'seen') return undefined;
  // One that waits on its ferret is the result of an item he had answered: it is there to be read.
  if (row.type === 'notice' && (row.noticeAs !== 'counts' || row.waiting === 'ferret')) return 'info';
  if (row.waiting === 'owner') return 'needs-you';
  if (row.waiting === 'snoozed') return 'later';
  return hasNewAnswer(row) ? 'answers' : 'waiting';
};

/** It wants only a Got it: an item whose round is one, or a notice. */
const onlyGotIt = (row: AskRow): boolean => row.gotIt !== undefined || row.type === 'notice';

/** The questions first, the Got its after them; each in the order they came. */
export const questionsFirst = (rows: readonly AskRow[]): readonly AskRow[] => [
  ...rows.filter(row => !onlyGotIt(row)),
  ...rows.filter(onlyGotIt),
];

/** The groups of a page, in screen order, with the empty ones left out. */
export const groupAsks = (rows: readonly AskRow[]): readonly AskGroup[] => {
  const by: Record<GroupId, AskRow[]> = { 'needs-you': [], answers: [], waiting: [], later: [], info: [] };
  for (const row of rows) {
    const group = row.state === 'open' ? groupOf(row) : undefined;
    if (group !== undefined) by[group].push(row);
  }
  return GROUP_IDS.filter(id => by[id].length > 0).map(id => ({
    id,
    title: GROUP_TITLES[id],
    rows: id === 'needs-you' ? questionsFirst(by[id]) : by[id],
  }));
};

/** The most notices of the Warden about single ferrets that stand one by one. Its notices about the machine are one of each kind; these are one per ferret. */
const FLAGS_ONE_BY_ONE = 5;

/** The Warden's notices about single ferrets that wait for a Got it, once they are too many to stand one by one; none while they are few. */
export const manyFlags = (rows: readonly AskRow[]): readonly AskRow[] => {
  const flags = rows.filter(
    row =>
      row.type === 'notice' &&
      row.raiser === WARDEN_RAISER &&
      row.about.kind === 'ferret' &&
      row.state === 'open' &&
      groupOf(row) === 'needs-you',
  );
  return flags.length > FLAGS_ONE_BY_ONE ? flags : [];
};

/** How many things wait on the owner: the number a badge shows. The Warden's many flags are one; a notice that only tells, a topic and a ferret's turn never count. */
export const needsYouCount = (rows: readonly AskRow[]): number => {
  const flags = manyFlags(rows).length;
  const all = rows.filter(row => groupOf(row) === 'needs-you' && row.state === 'open').length;
  return flags === 0 ? all : all - flags + 1;
};
