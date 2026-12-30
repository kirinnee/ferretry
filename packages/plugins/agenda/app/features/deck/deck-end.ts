/**
 * WHAT THE END OF THE DECK COUNTS (docs/agenda.md "Answer quickly"). Pure: nothing here reads or draws.
 *
 * SKIPPED  items skipped in this pass that are still open in the list now (answered or closed elsewhere drops out).
 * NEW      items open in the list that were not skipped in this pass and are not on their way out: the ones the deck did not open with,
 *          and the ones answered or put off here that the list dropped and holds again (a Later fell due, something reopened them).
 * TYPED    typed values and secrets: never in the deck, always in the list.
 * PUT OFF  a Later the machine took and no Undo took back. Not open; the end only says how many come back.
 * ELSEWHERE what is open and the deck does not hold: the Requests (a list of their own), the rows of the other filter, and whatever a cut read
 *          may still hide. Never "empty" while one waits or while the read was cut.
 * EMPTY    skipped, new, typed and elsewhere are all 0 and the read was not cut. Never "empty" while one waits.
 */

import type { AskRow } from '../../../contract/index.ts';
import type { AskList } from '../../lib/ask-store.ts';
import { type InboxFilter, inboxRows } from '../../lib/places.ts';
import { arrivals, isTyped } from './deck-order.ts';

type Counted = Pick<AskRow, 'id' | 'urgency' | 'at' | 'type' | 'gotIt' | 'request'>;

type Id = AskRow['id'];

/** What is open outside the deck's own rows. Requests put off are not in it: they wait on nobody now. */
export interface Elsewhere {
  /** Open Requests (the Requests list is never in the deck). */
  readonly requests: number;
  /** Open updates, when the deck holds the questions. */
  readonly updates: number;
  /** Open items that need the owner, when the deck holds the updates. */
  readonly needs: number;
  /** The read of the list was cut: more may wait behind it. */
  readonly cut: boolean;
}

/** A deck that holds the whole place. */
const NOTHING_ELSEWHERE: Elsewhere = { requests: 0, updates: 0, needs: 0, cut: false };

/** What the page's lists hold that a deck of `filter` does not: the other filter's rows, the Requests, and whether the read was cut. */
export const elsewhereOf = (
  rows: readonly AskRow[],
  requests: readonly AskRow[],
  filter: Exclude<InboxFilter, 'done'>,
  cut: boolean,
): Elsewhere => ({
  requests: requests.length,
  updates: filter === 'needs' ? inboxRows(rows, 'updates').length : 0,
  needs: filter === 'updates' ? inboxRows(rows, 'needs').length : 0,
  cut,
});

type Read = Pick<AskList, 'next' | 'held' | 'failed' | 'complete'>;

/**
 * Whether what the page read may be missing something: a read with more pages behind it, one that failed, one that is only what this device
 * held, or one that has not reached its end yet. "Nothing is open" is only known from a whole read of both lists (the items and the Requests).
 */
export const mayBeMore = (items: Read, requests: Read): boolean =>
  [items, requests].some(read => typeof read.next === 'string' || read.failed || read.held || !read.complete);

const nothingOpen = (elsewhere: Elsewhere): boolean =>
  elsewhere.requests === 0 && elsewhere.updates === 0 && elsewhere.needs === 0 && !elsewhere.cut;

export interface EndCounts<Row extends Counted> {
  /** The ids skipped in this pass that are still open, in the order the deck showed them. */
  readonly skipped: readonly Id[];
  /** The rows that came after the deck opened, in the order the deck would take them. */
  readonly fresh: readonly Row[];
  readonly typed: number;
  readonly putOff: number;
  readonly elsewhere: Elsewhere;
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
  readonly elsewhere?: Elsewhere;
}): EndCounts<Row> => {
  const open = new Set<string>(input.rows.map(row => row.id));
  const skipped = input.order.filter(id => input.skipped.has(id) && open.has(id));
  const known = input.opened.filter(id => !input.back.has(id) || input.skipped.has(id));
  const fresh = arrivals(known, input.rows);
  const typed = input.rows.filter(isTyped).length;
  const elsewhere = input.elsewhere ?? NOTHING_ELSEWHERE;
  return {
    skipped,
    fresh,
    typed,
    putOff: input.putOff.size,
    elsewhere,
    empty: skipped.length === 0 && fresh.length === 0 && typed === 0 && nothingOpen(elsewhere),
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
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
/** What else is open, in plain words; none when nothing is open elsewhere and the read was whole. */
export const elsewhereLine = (elsewhere: Elsewhere): string | null => {
  const parts = [
    elsewhere.requests === 0 ? null : plural(elsewhere.requests, 'request', 'requests'),
    elsewhere.updates === 0 ? null : plural(elsewhere.updates, 'update', 'updates'),
    elsewhere.needs === 0 ? null : plural(elsewhere.needs, 'item that needs you', 'items that need you'),
  ].filter((part): part is string => part !== null);
  const open = parts.length === 0 ? null : `Still open: ${parts.join(' and ')}.`;
  const more = elsewhere.cut ? 'There may be more in the list.' : null;
  return open === null ? more : more === null ? open : `${open} ${more}`;
};
export const comeBackLine = (count: number): string =>
  count === 1 ? '1 comes back later.' : `${count} come back later.`;
