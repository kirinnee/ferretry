/**
 * WHAT THE AGENDA'S OFFLINE COPY KEEPS, as one pure function over the roll-up a live read just landed.
 *
 * A WHITELIST, not a filter: each kept item is rebuilt field by field from the roll-up's item, so a field this file does
 * not name never reaches the copy, whatever the daemon adds to an item later. Kept: the title (`subject`), the body
 * (`why`), the labels of a multiple-choice ask's options, whether it is an open item or a notice, and when it began
 * waiting. Never kept, by construction:
 *   - history, versions (`revisions`), answers, replies, delivery state, attachments, related tasks, step lists;
 *   - an `input` card (a secure entry: its target and its fill-in form are vault material; the roll-up already swaps its
 *     words for fixed sentences, and this file drops the card as well);
 *   - a parked item (snoozed or replied): the copy is of what needs the owner now;
 *   - an item on the ferret's turn.
 * What is left is authored ask text (the roll-up route's guard says it holds "no pane, page or vault text",
 * manifest/actions/10-roll-up.actions.ts). A ferret can still quote anything it saw in an ask's words: the accepted risk
 * docs/security.md names.
 */

import type { AgendaItem } from '@ferretry/core-asks/contract';
import { isOnOwner } from '../../lib/agenda-inbox.ts';
import type { RollupBoards } from '../../lib/agenda-rollup.ts';

/** How many items one machine's copy keeps (newest waiting first). */
export const COPY_ITEMS = 100;
/** The longest body a copied item keeps, in characters. */
const COPY_BODY_CHARS = 2_000;

/** One kept item: read-only words. */
export interface CopiedItem {
  /** The ferret (conversation) the item is on. */
  readonly ferretId: string;
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** The labels of a multiple-choice ask's options; empty for any other ask. */
  readonly options: readonly string[];
  /** An open item waiting on the owner, or a plain notification. */
  readonly status: 'open' | 'notice';
  /** When the item began waiting (an instant string): the copy's "updated". */
  readonly updatedAt: string;
}

const copied = (ferretId: string, item: AgendaItem): CopiedItem => ({
  ferretId,
  id: item.id,
  title: item.subject,
  body: item.why.slice(0, COPY_BODY_CHARS),
  options: item.ask?.kind === 'multiple-choice' ? item.ask.options.map(option => option.label) : [],
  status: item.notice === true ? 'notice' : 'open',
  updatedAt: item.waitingSince,
});

const keepable = (item: AgendaItem): boolean => item.kind !== 'input' && item.parked === undefined && isOnOwner(item);

/** The newest {@link COPY_ITEMS} keepable items of a machine's roll-up, newest first. */
export const selectItems = (boards: RollupBoards): readonly CopiedItem[] => {
  const kept: CopiedItem[] = [];
  for (const [ferretId, items] of boards)
    for (const item of items) if (keepable(item)) kept.push(copied(ferretId, item));
  return kept
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.id.localeCompare(right.id))
    .slice(0, COPY_ITEMS);
};

/** Whether a value read back from a sealed row has the shape of a copy (a row of an older shape reads as no copy). */
export const isCopiedItems = (value: unknown): value is readonly CopiedItem[] =>
  Array.isArray(value) &&
  value.every(
    entry =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as CopiedItem).ferretId === 'string' &&
      typeof (entry as CopiedItem).id === 'string' &&
      typeof (entry as CopiedItem).title === 'string' &&
      typeof (entry as CopiedItem).body === 'string' &&
      Array.isArray((entry as CopiedItem).options) &&
      ((entry as CopiedItem).status === 'open' || (entry as CopiedItem).status === 'notice') &&
      typeof (entry as CopiedItem).updatedAt === 'string',
  );
