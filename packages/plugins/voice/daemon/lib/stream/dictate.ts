import type { StreamStart, TurnOutcome } from '../../../contract/index.ts';
import type { PendingWords } from './units.ts';

/**
 * DICTATION ON THE MACHINE (V-6a): a device with no speech engine that fits sends its microphone to this machine's transcriber and
 * gets the words back. It is the `test` stream (live words, nothing sent to a ferret) with three differences, all decided here:
 *
 *   - ONE TAKE, not turns: a pause is part of the take. It ends when the device MUTES (Stop) or at the turn cap, never on silence.
 *   - THE FINAL TEXT ONCE: when the take is decoded its words are the `final` revision, and they are sent whole, fragment by fragment.
 *   - THE STREAM ENDS ITSELF once that text (or the reason there is none) has gone down: the device never has to guess when to leave.
 *
 * The dispatcher (`session.ts`) asks these two questions at its own seams; nothing here touches the socket, the engine or a ferret.
 */

/** Whether this stream is a dictation. */
export const isDictation = (start: StreamStart | undefined): boolean => start?.purpose === 'dictate';

/**
 * Whether a take that ended is over for the device: its outcome is known AND every fragment of its final words has been sent
 * (the outcome is all a take with no words has to say). Asked right after a unit was sent, so "sent" is literal.
 */
export function dictationDone(
  start: StreamStart | undefined,
  last: TurnOutcome | undefined,
  words: PendingWords | undefined,
): boolean {
  if (!isDictation(start) || last === undefined) return false;
  if (last.outcome !== 'heard') return true;
  return words === undefined || words.offset >= words.text.length;
}
