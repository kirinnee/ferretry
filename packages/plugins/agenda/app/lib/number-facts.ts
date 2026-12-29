import type { ItemNumberFacts } from '@ferretry/app/ui';
import type { AskRow } from '../../contract/index.ts';
import { closedWord } from './closed-words.ts';
import { groupOf } from './group-asks.ts';
import { rowState } from './row-state.ts';

/**
 * WHAT THE SMALL CARD ON AN AGENDA ITEM'S NUMBER SAYS: where it stands in the words the row already has (`rowState`) and whether it needs
 * the owner (the item waits on them: the list's own "Needs you" group).
 */
export const askNumberFacts = (
  row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'snoozedUntil' | 'told' | 'noticeAs'>,
  from?: string,
): ItemNumberFacts => {
  const needsYou = row.state === 'open' && groupOf(row) === 'needs-you';
  // A row that needs the owner says so once: its own state word is that sentence.
  return { ...(needsYou ? {} : { stands: rowState(row, from).words }), needsYou };
};

/**
 * THE SAME FOR A REQUEST ROW. A Request in the open list waits on the owner whatever its kind, so its card says so in the one sentence the
 * ordinary rows use; a notice-kind Request would otherwise read "To read … Needs you: No" while it sits under "Requests". One the owner
 * put off (resting) says where it stands like any other row.
 */
export const requestNumberFacts = (
  row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'snoozedUntil' | 'told' | 'noticeAs'>,
): ItemNumberFacts => (row.state === 'open' && row.waiting === 'owner' ? { needsYou: true } : askNumberFacts(row));

/**
 * THE CARD ON THE NUMBER IN AN ITEM'S HEAD: the list's own reading, so a row and its page never say two things (a Request is the row the
 * machine marked). An item the program closed after a yes or a no is stored as dismissed; its page knows the reason, so it says that one.
 */
export const openNumberFacts = (
  row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'snoozedUntil' | 'told' | 'noticeAs' | 'request'> & {
    readonly closeReason?: string | undefined;
  },
): ItemNumberFacts => {
  if (row.state === 'dismissed' && row.closeReason !== undefined && row.closeReason !== 'dismissed')
    return { stands: closedWord(row), needsYou: false };
  return row.request === undefined ? askNumberFacts(row) : requestNumberFacts(row);
};
