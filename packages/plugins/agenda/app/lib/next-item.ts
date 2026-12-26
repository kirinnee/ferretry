/**
 * THE NEXT ITEM THAT NEEDS THE OWNER (Kirin, 2026-12-25: "it should close on move on to the next agenda immediately"): the one after the
 * item just answered, in the order of the list it stands in, then from the top; the other list (Requests or the Inbox) after that. A
 * secure entry is never next: it opens in its own window, not on an item page.
 */

import type { AskRow } from '../../contract/index.ts';
import { inboxRows, opensRequestModal, type Place, requestsOf } from './places.ts';
import { refusedFirst } from './refused-first.ts';

export const nextItem = (
  rows: readonly AskRow[],
  current: string,
  place: Place,
  refusals: readonly { readonly itemId?: string }[] = [],
): AskRow | undefined => {
  const needs = refusedFirst(inboxRows(rows, 'needs'), refusals);
  const requests = requestsOf(rows).filter(row => !opensRequestModal(row));
  const order = place === 'requests' ? [...requests, ...needs] : [...needs, ...requests];
  const at = order.findIndex(row => row.id === current);
  return [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))][0];
};
