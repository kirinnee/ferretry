/**
 * The button a Talk notice carries when nothing can run voice mode as it is: it opens Settings › Voice mode for THIS machine
 * at the control that fixes it (the speech row), so Talk never dead-ends on a sentence alone (B5-26).
 */
import { daemonSettingsHref, useOptionalRouter } from '@ferretry/app';
import { Settings } from 'lucide-react';

/** The row the jump lands on: Settings › Voice mode › Speech on this machine. */
export const SPEECH_ROW_ID = 'settings-voice-mode-speech';

/** Where the jump goes for one machine. */
export const voiceModeSettingsHref = (daemon: string): string =>
  `${daemonSettingsHref(daemon, 'voice', 'voice-mode')}#${SPEECH_ROW_ID}`;

export function VoiceSettingsJump() {
  const router = useOptionalRouter();
  const route = router?.route;
  const daemon = route !== undefined && 'daemon' in route ? route.daemon : undefined;
  if (router === null || daemon === undefined) return null;
  return (
    <button
      className="kt-btn kt-btn--sm"
      data-variant="primary"
      data-voice-mode-settings-jump=""
      onClick={() => router.navigate(voiceModeSettingsHref(daemon))}
      type="button"
    >
      <Settings aria-hidden="true" size={14} /> Open voice settings
    </button>
  );
}
