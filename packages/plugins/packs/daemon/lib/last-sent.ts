/**
 * WHAT EACH MEMBER OF A PACK LAST SENT THE ASKING FERRET, for the table's "Last reported" column (docs/pack-mode.md, "Last
 * line"). Read from ONE ferret's delivery queue — the asking ferret's (the owner's view asks for the pack's root) — never from
 * a member's own files: a message lives where it was SENT TO, so a pack of fifty helpers is one queue read, not fifty.
 *
 * Only what a member said to that ferret counts: a message to anybody else is not in this queue, a message the daemon wrote
 * ("N messages are waiting") has no member as its sender, and one that was cancelled or failed was never reported. The queue
 * lists messages in the order they were accepted, so the scan runs newest first and stops as soon as every member is found, or
 * after {@link LAST_SENT_SCAN_MAX} messages, so a lead that has been written to for months costs one bounded walk of
 * what the queue already holds in memory. A long message carries the preview the queue keeps for it; the table cuts one line.
 *
 * The text is returned WHOLE and unmasked: the table masks it before cutting it, in the one batch it already runs.
 */
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import type { Instant } from '@ferretry/std';

/** The most messages one table looks at, newest first. */
export const LAST_SENT_SCAN_MAX = 2_000;

/** One member's newest message to the asking ferret. */
export interface LastSent {
  readonly at: Instant;
  readonly text: string;
}

/** Messages that never reached the asking ferret as a report. */
const NOT_REPORTED: ReadonlySet<QueuedMessage['state']> = new Set(['cancelled', 'failed']);

/** The newest message each of `members` sent to the ferret whose queue `queue` is; a member that sent none is absent. */
export function lastSentBy(queue: readonly QueuedMessage[], members: readonly string[]): ReadonlyMap<string, LastSent> {
  const wanted = new Set(members);
  const found = new Map<string, LastSent>();
  const floor = Math.max(0, queue.length - LAST_SENT_SCAN_MAX);
  for (let index = queue.length - 1; index >= floor && found.size < wanted.size; index -= 1) {
    const message = queue[index];
    if (message === undefined || message.sender !== 'agent' || message.from === undefined) continue;
    if (!wanted.has(message.from) || NOT_REPORTED.has(message.state) || message.text.trim() === '') continue;
    const kept = found.get(message.from);
    if (kept === undefined || Date.parse(message.enqueuedAt) > Date.parse(kept.at))
      found.set(message.from, { at: message.enqueuedAt, text: message.text });
  }
  return found;
}
