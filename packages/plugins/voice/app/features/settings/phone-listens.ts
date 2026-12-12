/**
 * WHAT HEARS THE PERSON ON THIS PHONE, as the settings rows must tell it (B5-23 review: the browser speech disclosure).
 *
 * Playing a reply and turning the microphone into words are two different acts with two different promises: a phone's own
 * reply voice never sends the text anywhere, but the browser's own speech recognition can send what the person SAYS to the
 * browser's vendor. This reads the same facts Talk reads (`phoneListenerSettings`), so a row says what Talk will really do:
 *
 *   `own`      this device's chosen on-device engine is installed and listens: the audio stays on the phone;
 *   `browser`  the browser's own speech listens (chosen, or the default when nothing on-device can): the vendor may get the audio;
 *   `none`     nothing on this phone can listen, so nothing is sent.
 */
import { useOptionalSttSettings } from '../../hooks/use-optional-stt-settings.ts';
import { browserRecognitionProvider } from '../../lib/stt/browser-recognition.ts';
import { DEFAULT_STT_SETTINGS } from '../../lib/stt/stt-settings.ts';
import { phoneListenerSettings } from '../../lib/voice-mode/phone-listener.ts';
import { useOnDeviceVoices } from '../../lib/voice-store.tsx';

export type PhoneListens = 'own' | 'browser' | 'none';

export function usePhoneListens(): PhoneListens {
  const own = useOptionalSttSettings() ?? DEFAULT_STT_SETTINGS;
  const voices = useOnDeviceVoices();
  const used = phoneListenerSettings(own, {
    browserAvailable: browserRecognitionProvider().support.available,
    onDeviceReady: engine => voices?.get(engine)?.getSnapshot().phase === 'installed',
  });
  if (used === null) return 'none';
  return used.engine === 'browser' ? 'browser' : 'own';
}
