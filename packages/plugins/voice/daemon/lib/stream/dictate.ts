import type { StreamStart, TurnOutcome, VoiceSpan } from '../../../contract/index.ts';
import { LEAD_IN, SECOND } from './samples.ts';
import type { PendingWords } from './units.ts';

/**
 * DICTATION ON THE MACHINE (V-6a): a device with no speech engine that fits sends its microphone to this machine's transcriber and
 * gets the words back. It is the `test` stream (live words, nothing sent to a ferret) with three differences, all decided here:
 *
 *   - ONE TAKE, not turns: a pause is part of the take. It ends when the device MUTES (Stop) or at the turn cap, never on silence.
 *     A LONG pause is not handed to the engine, which loses words around it: {@link longQuiets} (an engine that hears
 *     such a pause as well as none is given it: `VoiceTurn.quiet`).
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

/** A quiet longer than this is left out of what the engine hears, and ends the part it hears (`engine/parted-turn.ts`). */
export const LONG_QUIET = SECOND;

/**
 * The long quiets in what was looked at, each from where the voice before it ends to where the next begins (both with the margin a
 * voice always gets): what the engine is not given. `heardTo`: how far it has been given the sound, always up to the end of a voice.
 */
export function longQuiets(
  voice: readonly VoiceSpan[],
  heardTo: number,
): readonly { readonly from: number; readonly to: number }[] {
  const left: { from: number; to: number }[] = [];
  let before = heardTo;
  for (const span of voice) {
    if (span.end <= heardTo) continue;
    if (span.start - (before - LEAD_IN) > LONG_QUIET) left.push({ from: before, to: span.start - LEAD_IN });
    before = span.end + LEAD_IN;
  }
  return left;
}
