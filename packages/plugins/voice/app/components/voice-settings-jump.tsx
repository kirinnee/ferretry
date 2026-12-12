/**
 * The button a Talk notice carries when nothing can run voice mode as it is: it opens Settings › Voice mode for THIS machine
 * at the control that fixes it (the speech row), so Talk never dead-ends on a sentence alone (B5-26).
 */
import { daemonSettingsHref, useOptionalRouter } from '@ferretry/app';
import { Settings } from 'lucide-react';
import type { SettingsTarget } from '../lib/voice-mode/phone-listener.ts';

/** The row the jump lands on: Settings › Voice mode › Speech on this machine. */
export const SPEECH_ROW_ID = 'settings-voice-mode-speech';

/** The Keep audio on this phone row, for a person who chose to keep audio on the phone and has nothing to listen with. */
const KEEP_ROW_ID = 'settings-voice-mode-on-phone';

/** Where the jump goes for one machine: the speech row (default), the Keep audio row, or the dictation engines (Settings › Voice). */
export const voiceModeSettingsHref = (daemon: string, target: SettingsTarget = 'speech'): string =>
  target === 'dictation'
    ? daemonSettingsHref(daemon, 'voice', 'voice')
    : `${daemonSettingsHref(daemon, 'voice', 'voice-mode')}#${target === 'keep' ? KEEP_ROW_ID : SPEECH_ROW_ID}`;

export function VoiceSettingsJump({ target = 'speech' }: { readonly target?: SettingsTarget }) {
  const router = useOptionalRouter();
  const route = router?.route;
  const daemon = route !== undefined && 'daemon' in route ? route.daemon : undefined;
  if (router === null || daemon === undefined) return null;
  return (
    <button
      className="kt-btn kt-btn--sm"
      data-variant="primary"
      data-voice-mode-settings-jump=""
      onClick={() => router.navigate(voiceModeSettingsHref(daemon, target))}
      type="button"
    >
      <Settings aria-hidden="true" size={14} /> Open voice settings
    </button>
  );
}
