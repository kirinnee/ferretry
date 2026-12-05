// WAITING MESSAGES, HIDDEN FROM THE CHAT — EXCEPT THE ONES THIS DEVICE JUST SENT.
//
// A message that has not gone into the ferret yet — a send in the machine's queue, a ferret's note held to be
// combined with others — is not part of the conversation, so the chat does not draw it at all (the owner's call,
// 2026-11-04: "hide fully"). It lives on the Queue page, where each can be read, edited or taken back, and appears in
// the chat once it is delivered. A message that needs the person (failed, refused, unconfirmed, typed but not sent) is
// NOT waiting and stays.
//
// The owner's own send is the exception (2026-12-04, "it should immediately show on the conversation itself"): while
// this device still holds it (sending, queued on this phone, sent) it is drawn, and it is handed off ONLY to a visible
// replacement with the same id (`landedIdsShown`). Pure decisions: no clock, no network.

import type { OutboxEntry } from '../composer/send-outbox.ts';
import type { LedgerSendRecord } from './send-ledger.ts';
import { effectiveQueueState } from '../queue/send-queue.ts';
import type { TranscriptEntry } from './transcript-entries.ts';

/**
 * Is this send still WAITING to go into the ferret? False for everything else — a message that needs the
 * person, one being typed this instant, a settled or cancelled one, and a delivered one.
 */
export const isWaitingSend = (record: LedgerSendRecord): boolean => {
  if (record.fate !== 'accepted' && record.fate !== 'queued') return false;
  if (record.unread !== undefined || record.typedNotSent === true || record.withdrawn === true) return false;
  // Held by this device: the person's own send, drawn from the tap (sending, queued on this phone, sent, refused).
  if (record.outbox !== undefined) return false;
  const state = effectiveQueueState(record);
  if (state !== undefined) return state === 'queued';
  // No queue view (a daemon from before the queue): the ledger's own word — held for a revive, or in the
  // agent's native queue. A bare `accepted` is "being checked", a moment from landing, and stays drawn.
  return record.held === true || record.fate === 'queued';
};

/** The conversation without the cards for messages still waiting. Rows that are not waiting are untouched. */
export const hideWaiting = (entries: readonly TranscriptEntry[]): readonly TranscriptEntry[] => {
  const kept = entries.filter(
    entry =>
      entry.kind !== 'ledger' ||
      entry.ledger === undefined ||
      entry.settled !== undefined ||
      !isWaitingSend(entry.ledger),
  );
  return kept.length === entries.length ? entries : kept;
};

/**
 * The ids of messages this device kept drawn after the machine accepted them, whose own row the chat can now show: the
 * machine's record has the id AND is not itself waiting (a waiting one is hidden, so the kept row must stay).
 */
export const landedIdsShown = (
  rows: readonly LedgerSendRecord[],
  entries: readonly OutboxEntry[],
): readonly string[] => {
  const visible = new Set(rows.filter(row => !isWaitingSend(row)).map(row => row.sendId));
  return entries.filter(entry => entry.phase === 'sent' && visible.has(entry.id)).map(entry => entry.id);
};
