/**
 * LIVE WORDS — what the dictation strip shows while recording, and the small helpers every engine shares.
 *
 * The engines that show words while you speak (Parakeet 0.6B · live, and the Parakeet 110M's streaming
 * sessions) report them as {@link NearLiveState}: COMMITTED words never change again, INTERIM words are
 * the phrase still being heard and are shown greyed. The 0.6B model's own near-live re-reading of a
 * rolling window is gone with that engine (V-6b); only the state they all report stays.
 */

import { PARAKEET_SAMPLE_RATE } from './audio-capture.ts';

/** What the dictation strip shows while recording. */
export interface NearLiveState {
  /** Words the engine will not change again. */
  readonly committed: string;
  /** The words after those. Provisional, shown greyed. */
  readonly interim: string;
  /** True once this device proved too slow to keep up; the final pass still runs on Stop. */
  readonly paused: boolean;
}

/** Said, verbatim, when live words stop for this take. */
export const NEAR_LIVE_PAUSED_COPY = 'live words paused — device too slow';

/** Shorter than this is a tap, not speech: a quarter of a second. */
export const MIN_SPEECH_SAMPLES = PARAKEET_SAMPLE_RATE / 4;

/** Words → one line, the way the strip and the draft read them. */
export const joinWords = (...parts: readonly string[]): string =>
  parts
    .map(part => part.trim())
    .filter(Boolean)
    .join(' ');
