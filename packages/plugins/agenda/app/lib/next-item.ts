/**
 * THE NEXT ITEM THAT NEEDS THE OWNER (Kirin, 2026-12-25: "it should close on move on to the next agenda immediately"): the one after the
 * item just answered, in the order of the Inbox, then from the top. A Request is never next: it is no agenda item and stands in its own group.
 */

import type { AskRow } from '../../contract/index.ts';
import { inboxRows } from './places.ts';
import { refusedFirst } from './refused-first.ts';

export const nextItem = (
  rows: readonly AskRow[],
  current: string,
  refusals: readonly { readonly itemId?: string }[] = [],
): AskRow | undefined => {
  const order = refusedFirst(inboxRows(rows, 'needs'), refusals);
  const at = order.findIndex(row => row.id === current);
  return [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))][0];
};
