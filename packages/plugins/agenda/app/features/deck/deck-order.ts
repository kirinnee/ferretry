/**
 * THE ORDER OF THE DECK (docs/agenda.md "Answer quickly"): the questions, then the Got its; inside each the most urgent first and, among equals, the one waiting longest. Requests are one queue, the oldest first whatever their urgency. The deck
 * takes its list ONCE when it opens ({@link openDeck}); after that an item answered or closed elsewhere is dropped
 * ({@link keepOpen}) and an item raised since waits for "All sorted" ({@link arrivals}). Pure: nothing here reads or draws.
 */

import type { AskRow } from '../../../contract/index.ts';

type Orderable = Pick<AskRow, 'id' | 'urgency' | 'at' | 'type' | 'gotIt' | 'request'>;

/** What moves a row up. Requests stand before the items and none of them passes another: they are one queue, as in their list and in the window. */
const lift = ({ request, urgency }: Pick<AskRow, 'urgency' | 'request'>): number =>
  request === undefined ? urgency : Number.POSITIVE_INFINITY;

/** A typed value or a secret (Vault draws it, and holds its own view while it sends) is never in the deck: it is in the list. */
export const isTyped = (row: Pick<AskRow, 'type'>): boolean => row.type === 'input';

/** Questions before Got its, Requests before the items, most urgent first among items, then the oldest; two equal rows keep the order they came in. */
const deckOrder = <Row extends Orderable>(rows: readonly Row[]): readonly Row[] =>
  rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        Number(a.row.gotIt !== undefined) - Number(b.row.gotIt !== undefined) ||
        (lift(a.row) === lift(b.row) ? 0 : lift(b.row) - lift(a.row)) ||
        Date.parse(a.row.at) - Date.parse(b.row.at) ||
        a.index - b.index,
    )
    .map(({ row }) => row);

/** The ids the deck holds when it opens. */
export const openDeck = (rows: readonly Orderable[]): readonly AskRow['id'][] =>
  deckOrder(rows.filter(row => !isTyped(row))).map(row => row.id);

/**
 * The deck's ids that are still open on the machine, in the deck's order: an answered or closed one is gone. `keep` names the ones
 * this device itself just hid by answering (the card stays until the machine has the answer or refuses it), which is not the same
 * as an item closed elsewhere.
 */
export const keepOpen = (
  deck: readonly AskRow['id'][],
  stillOpen: readonly Pick<AskRow, 'id'>[],
  keep: ReadonlySet<string> = new Set(),
): readonly AskRow['id'][] => {
  const open = new Set(stillOpen.map(row => row.id as string));
  return deck.filter(id => open.has(id) || keep.has(id));
};

/** Rows that came after the deck opened (in the order the deck would take them): "All sorted" offers them. */
export const arrivals = <Row extends Orderable>(
  opened: readonly AskRow['id'][],
  nowOpen: readonly Row[],
): readonly Row[] => {
  const known = new Set<string>(opened);
  return deckOrder(nowOpen.filter(row => !known.has(row.id) && !isTyped(row)));
};
