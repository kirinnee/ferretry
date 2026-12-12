/**
 * WHAT LISTENS WHEN VOICE MODE RUNS ON THE PHONE, and whether anything can. Pure.
 *
 * Talk must never dead-end (B5-26). The person's own dictation engine listens when it can run right now. When it cannot
 * (dictation unchosen, or its model not installed here), the browser's own speech recognition listens instead: it needs no
 * download, so it is the default that works out of the box. It can send the audio to the browser's maker, so the banner of
 * the panel says so while it runs. When the browser has none either, nothing here can listen, and Talk sends the person to
 * Settings › Voice mode instead of starting something silent.
 */
import type { SttSettings } from '../stt/stt-settings.ts';
import { isOnDeviceEngine } from '../stt/stt-settings.ts';

export interface PhoneListenerFacts {
  /** Whether the browser's own speech recognition can run here (`browserRecognitionProvider().support.available`). */
  readonly browserAvailable: boolean;
  /** Whether this on-device engine's model is installed and can open here. */
  readonly onDeviceReady: (engine: string) => boolean;
}

/** The settings the phone's engine listens with, or `null` when nothing on this device can listen. */
export function phoneListenerSettings(settings: SttSettings, facts: PhoneListenerFacts): SttSettings | null {
  const own = settings.engine;
  const chosenWorks =
    settings.enabled && own !== null && (isOnDeviceEngine(own) ? facts.onDeviceReady(own) : facts.browserAvailable);
  if (chosenWorks) return settings;
  return facts.browserAvailable ? { ...settings, enabled: true, engine: 'browser' } : null;
}

/** The person's own engine is not the one listening: the panel's banner must say the browser's speech is. */
export const usesBrowserDefault = (own: SttSettings, used: SttSettings): boolean =>
  used.engine === 'browser' && !(own.enabled && own.engine === 'browser');

/** Said when the machine has no speech installed and this phone listens instead. */
export const noMachineSpeechBanner = (machine: string, browserDefault: boolean): string =>
  `${machine} has no speech installed, so voice mode uses this phone's own speech.${
    browserDefault ? " Your browser's speech may send what you say to its maker." : ''
  } Install speech on ${machine} in Settings › Voice mode for a private voice.`;

/** Said when nothing can listen, here or on the machine. */
export const nothingCanListenSentence = (machine: string): string =>
  `Voice mode cannot listen yet: ${machine} has no speech installed, and this browser has none of its own.`;
