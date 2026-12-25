/**
 * DID ANYTHING HAPPEN IN A FERRET'S TRANSCRIPT AFTER ITS LIMIT RESET: the proof the Warden takes before it sends the one go-on message to a
 * ferret the owner drives. "Still rate_limited" proves nothing: Claude goes on by itself some time after a reset (often within thirty seconds, one real run still waiting at +62 s) and can finish
 * between two looks, or while the daemon was down over the reset, and the limit mark stands until a turn CHANGE is recorded. A model message,
 * a tool call or a tool result after the reset (Claude's or the owner's) means the ferret has moved, and nothing is sent.
 *
 * Pure.
 */
import { instantMs } from './time.ts';

/**
 * What the end of the transcript says: `moved` after the reset, `cancelled` when the PERSON cancelled the automatic continue of this
 * limit, `quiet` since before it, `unread` when it cannot be told (nothing is sent on any but `quiet`).
 */
export type MovedAfterReset = 'moved' | 'cancelled' | 'waiting' | 'quiet' | 'unread';

/**
 * What a real Claude (2.1.353) writes as a system record when the person presses Esc on "Continuing automatically at ...": the cancel is in
 * the transcript, not only on the screen. The line that says it is waiting again ("Usage limit reached · set to continue automatically")
 * is written when the person waits again or the ferret is limited anew, and it comes after.
 */
const CANCELLED_NOTE = /^Automatic continue cancelled\b/iu;
/** The note Claude writes while it waits to go on by ITSELF at the reset ("Usage limit reached · set to continue automatically at 4:27pm"). */
const WAITING_NOTE = /^Usage limit reached\b.*\bset to continue automatically\b/iu;

/** The kinds that are the ferret's or the owner's own work; a usage line or a parser note is not. */
const WORK = new Set(['message', 'tool-call', 'tool-result']);

/** The newest events of a transcript, oldest first, read against the reset instant (milliseconds). An event with no time reads as unread. */
/** What the reading needs of one transcript event: the shape Conversation's wire events and its own Claude reader both have. */
export interface TranscriptNote {
  readonly kind: string;
  readonly role?: string;
  readonly text?: unknown;
  readonly timestamp?: string | undefined;
}

export function movedAfterReset(events: readonly TranscriptNote[], resetMs: number): MovedAfterReset {
  const newest = events.findLast(event => WORK.has(event.kind));
  if (newest === undefined) return 'unread';
  const at = instantMs(newest.timestamp);
  if (at === undefined) return 'unread';
  if (at > resetMs) return 'moved';
  // The NEWEST of the limit's own notes decides: a person's cancel is the newest work of the transcript, so no later line (the ferret's
  // waiting again after a restart, or work) has replaced it. An old cancel of an EARLIER limit has a later limit note after it.
  if (newest.kind !== 'message' || newest.role !== 'system' || typeof newest.text !== 'string') return 'quiet';
  const words = newest.text.trim();
  if (CANCELLED_NOTE.test(words)) return 'cancelled';
  // Claude's own waiting stands newest: it goes on by itself (often within thirty seconds, but not always: one real run still waited at +62 s), so the Warden gives it time.
  return WAITING_NOTE.test(words) ? 'waiting' : 'quiet';
}
