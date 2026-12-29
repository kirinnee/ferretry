/**
 * WHAT A ROW'S MENU MAY OFFER, as one pure reading of the row: only an act that works from a list, never one that would do nothing or that the
 * item's own page would refuse. Everything else is on the page, one press away (Open).
 *
 * - **Later** needs an item on the owner's turn, or one already put off; a notice is read, never put off.
 * - **Bring back** is for an item that is put off.
 * - **Not needed** closes it unanswered; an item the owner has answered needs no closing.
 * - A Request can always be put off and taken back, whatever kind of ask it was raised as (its own door, `request-acts.ts`); **Put away** only where
 *   the machine says so (a login that ended, a GitHub account that is signed out).
 * - A card its own plugin answers (a sign-in to approve, a loop that waits) has its own No on its page, so Not needed is not offered here. What
 *   Loops asks about a task can be put off and brought back all the same: the machine takes both.
 */

import type { AskRow } from '../../contract/index.ts';
import { hasNewAnswer } from './group-asks.ts';

interface RowActs {
  readonly later: boolean;
  readonly back: boolean;
  readonly notNeeded: boolean;
  readonly putAway: boolean;
}

const NONE: RowActs = { later: false, back: false, notNeeded: false, putAway: false };

/** Raisers whose own card answers the item (`ask-renderers.tsx`); a row does not know which of their items has one, so none is acted on here. */
const OWN_CARD: ReadonlySet<string> = new Set(['accounts', 'loops', 'ferrets']);

export const rowActs = (
  row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'raiser' | 'request' | 'putAway' | 'about' | 'from'>,
  /** False: this device may read and not answer, and the machine would refuse each of these. */
  mayAnswer = true,
): RowActs => {
  if (!mayAnswer) return NONE;
  if (row.state === 'open' && row.request !== undefined)
    return {
      later: row.waiting !== 'ferret',
      back: row.waiting === 'snoozed',
      notNeeded: false,
      putAway: row.putAway === true,
    };
  if (row.state !== 'open' || row.type === 'notice' || row.type === 'topic' || hasNewAnswer(row)) return NONE;
  const ownCard = row.raiser !== undefined && OWN_CARD.has(row.raiser);
  const loopsTask = row.raiser === 'loops' && row.about.kind === 'task' && row.from === undefined;
  if (ownCard && !loopsTask) return NONE;
  return { later: row.waiting !== 'ferret', back: row.waiting === 'snoozed', notNeeded: !ownCard, putAway: false };
};
