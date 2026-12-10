/**
 * THE THREE GROUPS OF THE AGENDA (PLAN §8): what needs you, what waits on a ferret, and what is only for your information.
 * A pure function of the rows one Find page holds; the page's order (urgent first, then newest) is each group's order.
 *
 * - **Needs you**: an open ask on the owner's turn that asks for something (every kind but a notice).
 * - **Waiting on a ferret**: an ask resting on its ferret's turn, and an ask the owner snoozed (nobody's turn until it returns).
 * - **For your information**: a notice.
 */

import type { AskRow } from '../../contract/index.ts';

const GROUP_IDS = ['needs-you', 'waiting', 'info'] as const;
export type GroupId = (typeof GROUP_IDS)[number];

const GROUP_TITLES: Readonly<Record<GroupId, string>> = {
  'needs-you': 'Needs you',
  waiting: 'Waiting on a ferret',
  info: 'For your information',
};

export interface AskGroup {
  readonly id: GroupId;
  readonly title: string;
  readonly rows: readonly AskRow[];
}

/** The group one open row belongs to. */
export const groupOf = (row: Pick<AskRow, 'type' | 'waiting'>): GroupId =>
  row.type === 'notice' ? 'info' : row.waiting === 'owner' ? 'needs-you' : 'waiting';

/** The groups of a page, in screen order, with the empty ones left out. */
export const groupAsks = (rows: readonly AskRow[]): readonly AskGroup[] => {
  const by: Record<GroupId, AskRow[]> = { 'needs-you': [], waiting: [], info: [] };
  for (const row of rows) if (row.state === 'open') by[groupOf(row)].push(row);
  return GROUP_IDS.filter(id => by[id].length > 0).map(id => ({ id, title: GROUP_TITLES[id], rows: by[id] }));
};

/** How many rows wait on the owner: the number a badge shows. A notice and a ferret's turn never count. */
export const needsYouCount = (rows: readonly AskRow[]): number =>
  rows.filter(row => groupOf(row) === 'needs-you' && row.state === 'open').length;
