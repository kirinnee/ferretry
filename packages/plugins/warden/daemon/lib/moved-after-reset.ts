/**
 * DID ANYTHING HAPPEN IN A FERRET'S TRANSCRIPT AFTER ITS LIMIT RESET: the proof the Warden takes before it sends the one go-on message to a
 * ferret the owner drives. "Still rate_limited" proves nothing: Claude goes on by itself about thirty seconds after a reset and can finish
 * between two looks, or while the daemon was down over the reset, and the limit mark stands until a turn CHANGE is recorded. A model message,
 * a tool call or a tool result after the reset (Claude's or the owner's) means the ferret has moved, and nothing is sent.
 *
 * Pure.
 */
import type { TranscriptEvent } from '@ferretry/plugin-conversation/contract';
import { instantMs } from './time.ts';

/** What the end of the transcript says: `moved` after the reset, `quiet` since before it, `unread` when it cannot be told (nothing is sent). */
export type MovedAfterReset = 'moved' | 'quiet' | 'unread';

/** The kinds that are the ferret's or the owner's own work; a usage line or a parser note is not. */
const WORK = new Set(['message', 'tool-call', 'tool-result']);

/** The newest events of a transcript, oldest first, read against the reset instant (milliseconds). An event with no time reads as unread. */
export function movedAfterReset(
  events: readonly Pick<TranscriptEvent, 'kind' | 'timestamp'>[],
  resetMs: number,
): MovedAfterReset {
  const newest = events.findLast(event => WORK.has(event.kind));
  if (newest === undefined) return 'unread';
  const at = instantMs(newest.timestamp);
  if (at === undefined) return 'unread';
  return at > resetMs ? 'moved' : 'quiet';
}
