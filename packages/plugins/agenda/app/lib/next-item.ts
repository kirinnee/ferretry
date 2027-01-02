/**
 * THE NEXT ITEM THAT NEEDS THE OWNER (Kirin, 2026-12-25: "it should close on move on to the next agenda immediately"): the one after the
 * item just answered, in the order of its ferret (`ferret-order.ts`), then from the top. A Request is never next: it is no agenda item and stands in its own group.
 *
 * OPENED FROM A FERRET'S CHAT (Kirin, 2026-12-26: "when moving on from an agenda, scope it to the current ferret ONLY"): `ferret` is that chat's ferret, and the
 * next item is one of THIS ferret only; none left means none, and the page goes back to its chat. Opened from the Inbox it is the next one there, over every
 * ferret; none left: the Inbox. Never the one just answered, and never one that is with its ferret since a reply (`inboxRows`).
 */

import type { AskRow } from '../../contract/index.ts';
import { inboxRows } from './places.ts';
import { ferretItems, type Refusals } from './ferret-order.ts';
import { refusedFirst } from './refused-first.ts';

const NONE: ReadonlySet<string> = new Set();

export const nextItem = (
  rows: readonly AskRow[],
  current: string,
  refusals: Refusals,
  /** A ferret's id, or `{ all: true }`: the Inbox's order, over every ferret. Said by name, so a door that forgets the ferret does not compile. */
  ferret: string | { readonly all: true },
  /** Skipped on this way through the ferret (`ferret-pass.ts`): they come again only when he asks for them. */
  skipped: ReadonlySet<string> = NONE,
): AskRow | undefined => {
  const order =
    typeof ferret === 'string'
      ? ferretItems(rows, ferret, 'needs', refusals)
      : refusedFirst(inboxRows(rows, 'needs'), refusals);
  const at = order.findIndex(row => row.id === current);
  return [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))].find(row => !skipped.has(row.id));
};
