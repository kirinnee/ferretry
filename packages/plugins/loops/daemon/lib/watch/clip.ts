/**
 * HOW MUCH OF A READING A WATCH KEEPS (ruling D11). Part D's `clipObservationText` keeps the START; a log's `ERROR` lands at
 * the END, so a command or file reading keeps the LAST `MAX_OBSERVATION_TEXT` characters and an http reading keeps the first
 * (Part D's own clip, called). Either way the flag says the reading is a slice, and Part D's rules read a slice correctly:
 * a phrase found in it is in the whole, a phrase not found is doubt.
 */
import { clipObservationText, MAX_OBSERVATION_TEXT } from '../../../contract/index.ts';

export interface Clipped {
  readonly text: string;
  readonly truncated: boolean;
}

const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** The last `MAX_OBSERVATION_TEXT` characters, never starting inside a surrogate pair. */
export const clipTail = (raw: string): Clipped => {
  if (raw.length <= MAX_OBSERVATION_TEXT) return { text: raw, truncated: false };
  let from = raw.length - MAX_OBSERVATION_TEXT;
  if (isLowSurrogate(raw.charCodeAt(from))) from += 1;
  return { text: raw.slice(from), truncated: true };
};

/** The first characters, Part D's own clip. */
export const clipHead = (raw: string): Clipped => clipObservationText(raw);
