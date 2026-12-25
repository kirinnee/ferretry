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
  /** `harness`: a line the harness wrote (Claude's own limit message), not something the model said. */
  readonly inputSource?: string;
  readonly timestamp?: string | undefined;
}

/** A line of the MODEL itself: a message of the assistant that is not the harness's own, a tool call or its result. */
const isModelWork = (event: TranscriptNote): boolean =>
  event.kind === 'tool-call' ||
  event.kind === 'tool-result' ||
  (event.kind === 'message' && event.role === 'assistant' && event.inputSource !== 'harness');

/** The words of a system note, or undefined when the event is not one. */
const noteWords = (event: TranscriptNote): string | undefined =>
  event.kind === 'message' && event.role === 'system' && typeof event.text === 'string' ? event.text.trim() : undefined;

export function movedAfterReset(events: readonly TranscriptNote[], resetMs: number): MovedAfterReset {
  const newest = events.findLast(event => WORK.has(event.kind));
  if (newest === undefined) return 'unread';
  const at = instantMs(newest.timestamp);
  if (at === undefined) return 'unread';
  if (at > resetMs) return 'moved';
  // The NEWEST of the limit's own TWO notes decides, and it stands until a real line of the model comes after it: the person may do anything
  // small after pressing Esc (a slash command, a typed word that gets the limit line back, another system note) and it is still their cancel.
  // A later limit writes its own waiting note after any cancel of an earlier one, and real work after the note ends it.
  const at2 = events.findLastIndex(event => {
    const words = noteWords(event);
    return words !== undefined && (CANCELLED_NOTE.test(words) || WAITING_NOTE.test(words));
  });
  if (at2 < 0) return 'quiet';
  if (events.slice(at2 + 1).some(isModelWork)) return 'quiet';
  // Claude's own waiting stands: it goes on by itself (often within thirty seconds, but not always: one real run still waited at +62 s), so the Warden gives it time.
  return CANCELLED_NOTE.test(noteWords(events[at2] as TranscriptNote) ?? '') ? 'cancelled' : 'waiting';
}
