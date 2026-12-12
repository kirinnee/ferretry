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
/**
 * Said where a phone's reply voice is chosen (setup and Settings): the reply voice only PLAYS sound, and what hears the person
 * is a separate thing. Used only while the browser's own speech is what listens, or would be when nothing on-device can.
 */
export const PHONE_LISTENING_BROWSER_NOTE = `Listening is separate from the reply voice. ${BROWSER_SPEECH_NAME} would hear you here, and your browser sends what you say to its vendor’s servers to turn it into words. An on-device engine in Settings › Voice keeps your voice on this phone.`;
/** The "Keep audio on this phone" promise, said only while an on-device engine is the one that listens. */
export const KEEP_ON_PHONE_PRIVATE =
  'On, voice mode listens and speaks on this phone. Your voice never leaves it: the engine you chose for dictation (Settings › Voice) turns it into words, and this phone’s voice reads the replies. Either way the words you say are sent to the ferret as messages.';
/** The same switch while the browser's speech listens (or would): the replies stay here, the voice may not. */
export const KEEP_ON_PHONE_BROWSER = `On, voice mode listens and speaks on this phone, and replies are read by this phone’s voice. But ${BROWSER_SPEECH_NAME} is what hears you, and your browser sends what you say to its vendor’s servers. Install an on-device engine in Settings › Voice to keep your voice on this phone. The words you say are sent to the ferret as messages.`;
/** The same switch when nothing on this phone can listen. */
export const KEEP_ON_PHONE_NONE =
  'On, voice mode uses this phone only. Nothing on this phone can listen yet, so install an on-device engine in Settings › Voice first. The words you say are sent to the ferret as messages.';
export const NO_ENGINE_NOTE =
  'Choose one to turn dictation on. You can switch at any time; each device keeps its own choice.';
