/**
 * WHAT THE INBOX DRAWS FROM THE ROLL-UP THIS DEVICE HOLDS, before the machine has answered: the open items of each machine
 * it has no live read of yet, as one pure function over the roll-up store's snapshot.
 *
 * A WHITELIST, not a filter: each row is rebuilt field by field from the held item, so a field this file does not name
 * never reaches the screen, whatever the daemon adds to an item later. Kept: the title (`subject`), the body (`why`), the
 * labels of a multiple-choice ask's options, whether it is an open item or a notice, and when it began waiting. Never
 * drawn, by construction:
 *   - history, versions (`revisions`), answers, replies, delivery state, attachments, related tasks, step lists;
 *   - an `input` card (a secure entry: its target and its fill-in form are vault material; the roll-up already swaps its
 *     words for fixed sentences, and this file drops the card as well);
 *   - a parked item (snoozed or replied): the list is of what needs the owner now;
 *   - an item on the ferret's turn.
 * What is left is authored ask text (the roll-up route's guard says it holds "no pane, page or vault text",
 * manifest/actions/10-roll-up.actions.ts). A ferret can still quote anything it saw in an ask's words: the accepted risk
 * docs/security/held-inbox-roll-up.md names.
 *
 * THE LIST IS READ ONLY. An answer given from a held row would be to an ask that may have changed, so a row carries no
 * answer controls at all: the person answers once the machine's own read lands (its rows replace these), or from the ask.
 */

import type { AgendaItem } from '@ferretry/core-asks/contract';
import { isOnOwner } from '../../lib/agenda-inbox.ts';
import type { RollupBoards, RollupSnapshot } from '../../lib/agenda-rollup.ts';
import type { DaemonId } from '../../shell.ts';

/** How many rows one machine's held list draws (newest waiting first). */
const HELD_ROWS = 100;
/** The longest body a row draws, in characters. */
const HELD_BODY_CHARS = 2_000;

/** One drawn row: read-only words. */
interface HeldRow {
  /** The ferret (conversation) the item is on. */
  readonly ferretId: string;
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** The labels of a multiple-choice ask's options; empty for any other ask. */
  readonly options: readonly string[];
  /** An open item waiting on the owner, or a plain notification. */
  readonly status: 'open' | 'notice';
  /** When the item began waiting (an instant string). */
  readonly updatedAt: string;
}

/** One machine the Inbox has no live read of yet, and the open items this device held of it. */
export interface HeldMachineRows {
  readonly daemonId: DaemonId;
  readonly machineName: string;
  readonly items: readonly HeldRow[];
  /** Epoch milliseconds the store last saw the machine say this (`StaleMark`'s `savedAt`). */
  readonly savedAt: number;
}

const row = (ferretId: string, item: AgendaItem): HeldRow => ({
  ferretId,
  id: item.id,
  title: item.subject,
  body: item.why.slice(0, HELD_BODY_CHARS),
  options: item.ask?.kind === 'multiple-choice' ? item.ask.options.map(option => option.label) : [],
  status: item.notice === true ? 'notice' : 'open',
  updatedAt: item.waitingSince,
});

const keepable = (item: AgendaItem): boolean => item.kind !== 'input' && item.parked === undefined && isOnOwner(item);

/** The newest {@link HELD_ROWS} drawable items of a machine's held roll-up, newest first. */
const heldRows = (boards: RollupBoards): readonly HeldRow[] => {
  const kept: HeldRow[] = [];
  for (const [ferretId, items] of boards) for (const item of items) if (keepable(item)) kept.push(row(ferretId, item));
  return kept
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.id.localeCompare(right.id))
    .slice(0, HELD_ROWS);
};

const NONE: readonly HeldMachineRows[] = [];

/**
 * The machines drawn from the held roll-up: those it holds a roll-up of and the Inbox has nothing live for. A machine with
 * any live read held (a roll-up read to the end, roll-up rows, or live Inbox rows from a board) is drawn from that.
 */
export const heldMachines = (
  machines: readonly { readonly daemonId: DaemonId; readonly name: string }[],
  rollup: RollupSnapshot,
  liveRows: ReadonlySet<DaemonId>,
): readonly HeldMachineRows[] => {
  const drawn = machines.flatMap(({ daemonId, name }): HeldMachineRows[] => {
    const held = rollup.held.get(daemonId);
    if (held === undefined) return [];
    if (rollup.complete.has(daemonId) || rollup.boards.has(daemonId) || liveRows.has(daemonId)) return [];
    return [{ daemonId, machineName: name, items: heldRows(held.boards), savedAt: held.savedAt }];
  });
  return drawn.length === 0 ? NONE : drawn;
};
