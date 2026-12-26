/**
 * WHAT A ROW'S MENU MAY OFFER, as one pure reading of the row: only an act that works from a list, never one that would do nothing or that the
 * item's own page would refuse. Everything else is on the page, one press away (Open).
 *
 * - **Later** needs an item on the owner's turn, or one already put off; a notice is read, never put off.
 * - **Bring back** is for an item that is put off.
 * - **Not needed** closes it unanswered; an item the owner has answered needs no closing.
 * - A card its own plugin answers (a sign-in to approve, a loop that waits) has its own No on its page, so neither is offered here.
 */

import type { AskRow } from '../../contract/index.ts';
import { hasNewAnswer } from './group-asks.ts';

interface RowActs {
  readonly later: boolean;
  readonly back: boolean;
  readonly notNeeded: boolean;
}

const NONE: RowActs = { later: false, back: false, notNeeded: false };

/** Raisers whose own card answers the item (`ask-renderers.tsx`); a row does not know which of their items has one, so none is acted on here. */
const OWN_CARD: ReadonlySet<string> = new Set(['accounts', 'loops']);

export const rowActs = (row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'raiser'>): RowActs => {
  if (row.state !== 'open' || row.type === 'notice' || row.type === 'topic' || hasNewAnswer(row)) return NONE;
  if (row.raiser !== undefined && OWN_CARD.has(row.raiser)) return NONE;
  return { later: row.waiting !== 'ferret', back: row.waiting === 'snoozed', notNeeded: true };
};
