/**
 * THE GROUPS OF THE AGENDA (PLAN §8): what needs you, what a ferret wrote on an item you answered, what waits on a ferret, what you put off,
 * and what is only to be read.
 * A pure function of the rows one Find page holds; the page's order (urgent first, then newest) is each group's order.
 *
 * - **Needs you**: an open ask on the owner's turn, so everything that waits for a press of theirs, a Got it too (every kind but a notice):
 *   the questions first, the Got its after them.
 * - **New answers**: an agenda item the owner answered and its ferret has written on since (open, not on the owner's turn). It asks for
 *   nothing, so it never counts as "needs you".
 * - **Waiting on a ferret**: an ask of the older kinds resting on its ferret's turn ("Need more info").
 * - **Later**: an ask the owner put off (nobody's turn until it returns).
 * - **For your information**: a notice.
 *
 * A TOPIC stands in none (owner, 25 Dec 2026: "topic is not an agenda … it doesn't ask for anything"): it is in no list and in no number.
 */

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

/** An agenda item the owner answered, open again only because its ferret wrote something on it. */
export const hasNewAnswer = (row: Pick<AskRow, 'type' | 'waiting'>): boolean =>
  row.type === 'agenda' && row.waiting === 'ferret';

/** The group one open row belongs to; none for a topic, which asks for nothing. */
export const groupOf = (row: Pick<AskRow, 'type' | 'waiting'>): GroupId | undefined => {
  if (row.type === 'topic') return undefined;
  if (row.type === 'notice') return 'info';
  if (row.waiting === 'owner') return 'needs-you';
  if (row.waiting === 'snoozed') return 'later';
  return hasNewAnswer(row) ? 'answers' : 'waiting';
};

/** The questions first, the Got its after them; each in the order they came. */
export const questionsFirst = (rows: readonly AskRow[]): readonly AskRow[] => [
  ...rows.filter(row => row.gotIt === undefined),
  ...rows.filter(row => row.gotIt !== undefined),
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

/** How many rows wait on the owner: the number a badge shows. A notice, a topic and a ferret's turn never count. */
export const needsYouCount = (rows: readonly AskRow[]): number =>
  rows.filter(row => groupOf(row) === 'needs-you' && row.state === 'open').length;
