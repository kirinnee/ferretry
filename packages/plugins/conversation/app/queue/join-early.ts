/**
 * THE CARDS THAT STAND BEFORE THE MACHINE'S OWN (`EarlySend`, the contract): joined to the rows a ferret shows, never two.
 *
 * A card is the machine's the moment ANY of its rows has the card's id: the row itself, its repeat under `<id>~2`, `~3` (a second try of the same
 * send), or the turn it was delivered inside (a row whose queue says `deliveredAs` that id). The id is the daemon's own, worked out by the page
 * from what it read: no text, no time, is ever compared. A Retry in the chat is made from the machine's own row, which is there first.
 */
import type { EarlySend } from '../../contract/index.ts';
import type { LedgerSendRecord } from '../chat/send-ledger.ts';

/** Whether a machine row IS the send of `sendId`: by its id, by a later try of it, or by the turn it was delivered inside. */
export const isTheSend = (row: LedgerSendRecord, sendId: string): boolean =>
  row.sendId === sendId || row.sendId.startsWith(`${sendId}~`) || row.queue?.deliveredAs === sendId;

export interface EarlyJoin {
  readonly rows: readonly LedgerSendRecord[];
  /** The cards the machine's own rows have replaced: the chat takes them out of the store. */
  readonly landed: readonly string[];
}

/** Adds the cards the machine has no row for yet, as rows "on its way"; the others are `landed`. */
export const joinEarly = (rows: readonly LedgerSendRecord[], cards: readonly EarlySend[]): EarlyJoin => {
  const landed: string[] = [];
  const added: LedgerSendRecord[] = [];
  for (const card of cards) {
    if (rows.some(row => isTheSend(row, card.sendId))) {
      landed.push(card.sendId);
      continue;
    }
    added.push({
      sendId: card.sendId,
      acceptedAt: card.at,
      message: card.message,
      attachmentIds: [],
      fate: 'accepted',
      senderKind: 'human',
      // Nothing of it can be edited, cancelled or tried again from here: it is the machine's card, only drawn early.
      outbox: { reason: card.waits ?? 'on its way', phase: 'sending', position: 1, of: 1, early: true },
    });
  }
  return { rows: added.length === 0 ? rows : [...rows, ...added], landed };
};
