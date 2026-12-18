import type { SpeakerVerdict } from '../../../contract/index.ts';
import { SPEAKER_THRESHOLDS } from '../speaker/thresholds.ts';

/**
 * WHETHER A BARE STOP THE SPEAKER LOCK CANNOT VOUCH FOR IS THE CALLER'S: the one rule, for the stop the lock is unsure of (let
 * through) and for the stop dropped over the reply (the machine sends it only when it is). A lost stop lets the ferret's work run on
 * and a false one costs little, so the lock's doubt alone never drops it; but a voice that scores nothing like the caller is
 * not "unsure", it is someone else's: `best` (the turn's best window score) must reach {@link SPEAKER_THRESHOLDS.bareStopScore}.
 * `undefined` is a lock that is off, unavailable, not yet locked or without a reading: no lock, so the stop is the caller's.
 */
export function stopIsCallers(verdict: SpeakerVerdict | undefined, best: number): boolean {
  return verdict === undefined || (verdict !== 'other' && best >= SPEAKER_THRESHOLDS.bareStopScore);
}

/** The line a judged bare stop leaves, for tuning the bar: numbers and codes only, never a word. */
export function bareStopFields(
  stream: string,
  turn: number,
  verdict: string,
  best: number,
  sent: boolean,
): Record<string, string | number | boolean> {
  return { stream, turn, score: Math.round(best * 100) / 100, verdict, sent };
}
