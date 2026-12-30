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
import { isSpokenSend, placeLedgerRows } from './ledger-placement.ts';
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
  // Voice is sent by the daemon, so it has no browser outbox. Its own ledger row is the grey bubble's replacement.
  if (isSpokenSend(record)) return false;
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
 * The ids the MACHINE's own rows would show in the chat as they stand: placed (worn by a transcript row, or a row of their
 * own) and not hidden as waiting. A delivered row the transcript has not carried yet is only "landing" — it will be dropped
 * after its grace — so it does not count. The device's own row is never part of this: it is what waits for it.
 */
export const machineShownIds = (
  transcript: readonly TranscriptEntry[],
  machineRows: readonly LedgerSendRecord[],
  nowMs: number,
): ReadonlySet<string> => {
  const ids = new Set<string>();
  for (const entry of hideWaiting(placeLedgerRows(transcript, machineRows, nowMs))) {
    if (entry.send !== undefined) ids.add(entry.send.sendId);
    else if (entry.ledger !== undefined && entry.ledger.fate !== 'delivered') ids.add(entry.ledger.sendId);
  }
  return ids;
};

/**
 * Of those, the ids whose machine row STAYS: the transcript carries it, or its fate is final. A row that is only being typed is drawn too, but a ferret
 * at work may refuse the typing, and then it waits again and is hidden: this device must not have let go of its own by then.
 */
export const machineLandedIds = (
  transcript: readonly TranscriptEntry[],
  machineRows: readonly LedgerSendRecord[],
  nowMs: number,
): ReadonlySet<string> => {
  const open = new Set(
    machineRows.filter(row => row.fate === 'accepted' || row.fate === 'queued').map(row => row.sendId),
  );
  const worn = new Set(placeLedgerRows(transcript, machineRows, nowMs).flatMap(entry => entry.send?.sendId ?? []));
  return new Set([...machineShownIds(transcript, machineRows, nowMs)].filter(id => worn.has(id) || !open.has(id)));
};

/** The messages this device kept drawn after the machine accepted them, whose own row the chat now shows for good: let go. */
export const landedIdsShown = (landed: ReadonlySet<string>, entries: readonly OutboxEntry[]): readonly string[] =>
  entries.filter(entry => entry.phase === 'sent' && landed.has(entry.id)).map(entry => entry.id);
