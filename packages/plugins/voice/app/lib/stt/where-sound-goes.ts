/**
 * WHERE THE SOUND OF A DICTATION GOES, SAID IN ONE PLACE. The microphone's tip, the recording panel (what is seen and what is read
 * aloud) and Settings take every sentence about it from here, and each is given WHO LISTENS, never the engine alone: an engine that is
 * chosen on a device it does not fit does not run, the computer does, and "audio never leaves it" would be untrue.
 *
 * `tests/unit/app/stt/where-sound-goes.test.ts` holds both halves: no sentence for the computer claims that the sound stays, and no
 * other file of this app makes the claim.
 */

import { BROWSER_SPEECH_NAME } from './engine-names.ts';

/** Who turns this device's dictation into words. */
type Listener =
  | { readonly by: 'engine'; readonly name: string }
  | { readonly by: 'computer'; readonly name: string }
  | { readonly by: 'browser' };

export interface SoundSentences {
  /** The microphone button's tip: after its dot, before its semicolon. */
  readonly tip: string;
  /** In sight in the panel from the first moment of recording on, before anything is said. */
  readonly seen: string;
  /** The panel, for a screen reader. */
  readonly aloud: string;
  /** Settings › Voice, under the engine that is chosen. */
  readonly settings: string;
  /** Settings › Voice, the help of Dictation. */
  readonly help: string;
}

/** Settings › Voice › Try it, on a device that has no memory for any on-device engine (no button beside it). */
export const NO_ENGINE_FITS = 'No speech engine fits this device.';
/** An engine card on such a device, short: the sentence of where the voice goes stands once beside the cards, not on each. */
export const TOO_LITTLE_MEMORY = 'This device has too little memory for it.';

/** "Never stored" is read to its end in `docs/voice/dictation.md`, "Dictation on the machine". */
const toComputer = (name: string): string => `to ${name} only, encrypted, and is never stored.`;

/** Every sentence about where the sound goes, for the one who listens. */
export function soundSentences(listener: Listener): SoundSentences {
  switch (listener.by) {
    case 'computer':
      return {
        tip: `No speech engine fits this device, so your voice goes to ${listener.name} only, encrypted, and is never stored`,
        seen: `No speech engine fits this device. Your voice goes ${toComputer(listener.name)}`,
        aloud: `No speech engine fits this device, so your voice goes to ${listener.name} only, encrypted end to end, and is never stored.`,
        settings: `This engine does not fit this device. Dictation here goes ${toComputer(listener.name)}`,
        help: `No speech engine fits this device. Your voice goes ${toComputer(listener.name)}`,
      };
    case 'engine':
      return {
        tip: `${listener.name} transcribes on this device`,
        seen: `${listener.name} transcribes on this device; audio never leaves it.`,
        aloud: `${listener.name} transcribes on this device: audio never leaves it, and dictation never sends it to your daemon.`,
        settings: `${listener.name} is active: audio never leaves this device.`,
        help: 'Dictation never sends microphone audio to your daemon.',
      };
    case 'browser':
      return {
        tip: 'Your browser’s speech service transcribes it',
        seen: 'Your browser sends this audio to its vendor’s servers; Ferretry only shows you the text.',
        aloud:
          'Dictation never sends microphone audio to your daemon, but your browser sends it to its vendor’s servers to transcribe it.',
        settings: `${BROWSER_SPEECH_NAME} is active: your browser sends what you say to its vendor’s servers to transcribe it.`,
        help: 'Dictation never sends microphone audio to your daemon.',
      };
  }
}

/** Where the words are being made, for "Transcribing on …". */
export const listeningPlace = (computer: string | null): string => computer ?? 'this device';
