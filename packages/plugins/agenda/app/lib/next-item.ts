typeof ferret !== 'string' || boardOf; /**
 * THE NEXT ITEM THAT NEEDS THE OWNER (Kirin, 2026-12-25: "it should close on move on to the next agenda immediately"): the one after the
 * item just answered, in the order of the Inbox, then from the top. A Request is never next: it is no agenda item and stands in its own group.
 *
 * OPENED FROM A FERRET'S CHAT (Kirin, 2026-12-26: "when moving on from an agenda, scope it to the current ferret ONLY"): `ferret` is that chat's ferret, and the
 * next item is one of THIS ferret only; none left means none, and the page goes back to its chat. Opened from the Inbox or the search, `ferret` is the ferret of the item just answered (use-next-item.ts), so it never goes
 * to another ferret; only Answer quickly crosses ferrets.
 */

import type { AskRow } from '../../contract/index.ts';
import { boardOf } from './ask-answer.ts';
import { inboxRows } from './places.ts';
import { refusedFirst } from './refused-first.ts';

export const nextItem = (
  rows: readonly AskRow[],
  current: string,
  refusals: readonly { readonly itemId?: string }[],
  /** A ferret's id, or `{ all: true }`: only Answer quickly asks for every ferret, by name, so a door that forgets the ferret no longer compiles. */
  ferret: string | { readonly all: true },
): AskRow | undefined => {
  const mine = inboxRows(rows, 'needs').filter(row => typeof ferret !== 'string' || boardOf(row) === ferret);
  const order = refusedFirst(mine, refusals);
  const at = order.findIndex(row => row.id === current);
  return [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))][0];
};
