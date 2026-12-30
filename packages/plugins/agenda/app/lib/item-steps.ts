/**
 * THE ITEM BEFORE AND THE ITEM AFTER (owner, 27 Dec 2026: "moving between agendas < > is gone? that existed in v4"): where an open item stands in
 * the list it was opened from, in that list's own order. From a ferret's chat that is this ferret's items (`ferret-order.ts`); from the Inbox it is the Inbox, under
 * the filter the item stands in, over every ferret. An item that stands in no open list (it is over, or a Request) has no neighbours.
 */

import type { AskRow } from '../../contract/index.ts';
import { ferretItems, type Refusals } from './ferret-order.ts';
import { inboxRows } from './places.ts';
import { refusedFirst } from './refused-first.ts';

export interface ItemPlace {
  /** From 1. */
  readonly at: number;
  readonly of: number;
  readonly before: AskRow | undefined;
  readonly after: AskRow | undefined;
}

const FILTERS = ['needs', 'updates', 'later'] as const;

export const itemPlace = (
  rows: readonly AskRow[],
  current: string,
  refusals: Refusals,
  /** The ferret whose list it is; without it the Inbox. */
  ferret: string | undefined,
): ItemPlace | undefined => {
  for (const filter of FILTERS) {
    const list =
      ferret === undefined
        ? refusedFirst(inboxRows(rows, filter), refusals)
        : ferretItems(rows, ferret, filter, refusals);
    const index = list.findIndex(row => row.id === current);
    if (index >= 0) return { at: index + 1, of: list.length, before: list[index - 1], after: list[index + 1] };
  }
  return undefined;
};
