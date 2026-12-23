/**
 * THE ORDER OF THE DECK (docs/agenda.md "Sort quickly"): most urgent first and, among equals, the one waiting longest. The deck
 * takes its list ONCE when it opens ({@link openDeck}); after that an item answered or closed elsewhere is dropped
 * ({@link keepOpen}) and an item raised since waits for "All sorted" ({@link arrivals}). Pure: nothing here reads or draws.
 */

import type { AskRow } from '../../../contract/index.ts';

type Orderable = Pick<AskRow, 'id' | 'urgency' | 'at'>;

/** Most urgent first, then the oldest; two equal rows keep the order they came in. */
export const deckOrder = <Row extends Orderable>(rows: readonly Row[]): readonly Row[] =>
  rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.urgency - a.row.urgency || Date.parse(a.row.at) - Date.parse(b.row.at) || a.index - b.index)
    .map(({ row }) => row);

/** The ids the deck holds when it opens. */
export const openDeck = (rows: readonly Orderable[]): readonly AskRow['id'][] => deckOrder(rows).map(row => row.id);

/** The deck's ids that are still open on the machine, in the deck's order: an answered or closed one is gone. */
export const keepOpen = (
  deck: readonly AskRow['id'][],
  stillOpen: readonly Pick<AskRow, 'id'>[],
): readonly AskRow['id'][] => {
  const open = new Set(stillOpen.map(row => row.id));
  return deck.filter(id => open.has(id));
};

/** Rows that came after the deck opened (in the order the deck would take them): "All sorted" offers them. */
export const arrivals = <Row extends Orderable>(opened: readonly string[], nowOpen: readonly Row[]): readonly Row[] => {
  const known = new Set(opened);
  return deckOrder(nowOpen.filter(row => !known.has(row.id)));
};
