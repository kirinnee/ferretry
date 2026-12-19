/**
 * THE SENTENCES THE ENGINE PICKER SAYS ABOUT THE ENGINE IN USE — shared by Settings › Voice (`engine-section.tsx`).
 *
 * "Audio never leaves this device" is said ONLY while an on-device engine is active — anywhere else it would be a
 * promise the active engine does not keep.
 */

import { BROWSER_SPEECH_NAME } from '../../lib/stt/engine-names.ts';

export const BROWSER_ENGINE_LABEL = BROWSER_SPEECH_NAME;

/** The active-engine sentences. */
export const BROWSER_ACTIVE_NOTE = `${BROWSER_SPEECH_NAME} is active: your browser sends what you say to its vendor’s servers to transcribe it.`;
export const NO_ENGINE_NOTE =
  'Choose one to turn dictation on. You can switch at any time; each device keeps its own choice.';
