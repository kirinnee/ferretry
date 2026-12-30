/**
 * WHAT THE END OF THE DECK COUNTS (docs/agenda.md "Answer quickly"). Pure: nothing here reads or draws.
 *
 * SKIPPED  items skipped in this pass that are still open in the list now (answered or closed elsewhere drops out).
 * NEW      items open in the list that were not skipped in this pass and are not on their way out: the ones the deck did not open with,
 *          and the ones answered or put off here that the list dropped and holds again (a Later fell due, something reopened them).
 * TYPED    typed values and secrets: never in the deck, always in the list.
 * PUT OFF  a Later the machine took and no Undo took back. Not open; the end only says how many come back.
 * EMPTY    all three of skipped, new and typed are 0. Never "empty" while one waits.
 */

import type { AskRow } from '../../../contract/index.ts';
import { arrivals, isTyped } from './deck-order.ts';

type Counted = Pick<AskRow, 'id' | 'urgency' | 'at' | 'type' | 'gotIt' | 'request'>;

type Id = AskRow['id'];

export interface EndCounts<Row extends Counted> {
  /** The ids skipped in this pass that are still open, in the order the deck showed them. */
  readonly skipped: readonly Id[];
  /** The rows that came after the deck opened, in the order the deck would take them. */
  readonly fresh: readonly Row[];
  readonly typed: number;
  readonly putOff: number;
  readonly empty: boolean;
}

export const endCounts = <Row extends Counted>(input: {
  /** Every id the deck has ever held (opened, plus the ones it took in since). */
  readonly opened: readonly Id[];
  /** Handled here, dropped by the list, and in the list again (`use-deck-lap.ts`). */
  readonly back: ReadonlySet<string>;
  /** The order of the pass on screen. */
  readonly order: readonly Id[];
  readonly rows: readonly Row[];
  readonly skipped: ReadonlySet<string>;
  readonly putOff: ReadonlySet<string>;
}): EndCounts<Row> => {
  const open = new Set<string>(input.rows.map(row => row.id));
  const skipped = input.order.filter(id => input.skipped.has(id) && open.has(id));
  const known = input.opened.filter(id => !input.back.has(id) || input.skipped.has(id));
  const fresh = arrivals(known, input.rows);
  const typed = input.rows.filter(isTyped).length;
  return {
    skipped,
    fresh,
    typed,
    putOff: input.putOff.size,
    empty: skipped.length === 0 && fresh.length === 0 && typed === 0,
  };
};

export const SORTED = 'All sorted.';
export const REVIEW_SKIPPED = 'Review skipped';
export const LEAVE_SKIPPED = 'Later';
export const SORT_NEW = 'Sort the new ones';

/** The question at the end when something was skipped. */
export const skippedQuestion = (count: number): string =>
  count === 1 ? 'You skipped 1. Look at it again?' : `You skipped ${count}. Look at them again?`;
export const emptyLine = (place: string): string => `Your ${place.toLowerCase()} is empty.`;
export const newLine = (count: number): string =>
  `${count} new ${count === 1 ? 'item' : 'items'} came in while you sorted.`;
export const typedLine = (count: number): string =>
  `${count === 1 ? '1 item wants a typed value.' : `${count} items want a typed value.`} ${count === 1 ? 'It is' : 'They are'} in the list.`;
export const comeBackLine = (count: number): string =>
  count === 1 ? '1 comes back later.' : `${count} come back later.`;
