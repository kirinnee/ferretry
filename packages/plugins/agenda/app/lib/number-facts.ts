import type { ItemNumberFacts } from '@ferretry/app/ui';
import type { AskRow } from '../../contract/index.ts';
import { groupOf } from './group-asks.ts';
import { rowState } from './row-state.ts';

/**
 * WHAT THE SMALL CARD ON AN AGENDA ITEM'S NUMBER SAYS: where it stands in the words the row already has (`rowState`) and whether it needs
 * the owner (the item waits on them: the list's own "Needs you" group).
 */
export const askNumberFacts = (
  row: Pick<AskRow, 'state' | 'type' | 'waiting' | 'snoozedUntil' | 'told' | 'noticeAs'>,
  from?: string,
): ItemNumberFacts => ({
  stands: rowState(row, from).words,
  needsYou: row.state === 'open' && groupOf(row) === 'needs-you',
});
