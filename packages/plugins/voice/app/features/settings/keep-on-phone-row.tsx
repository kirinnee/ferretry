/**
 * "Keep voice mode's audio on this phone": this device's choice, so it lives in this browser and nowhere else. On, voice
 * mode runs on this device's own speech engine and voice and never asks the machine (the machine is the default, and the
 * phone is otherwise only the fallback when it cannot be reached). The row also says what listens on the phone, because
 * the promise differs: an installed on-device engine keeps the audio here, the browser's own speech may not.
 */
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { SettingRow, SettingSwitch } from '../../shell-voice.ts';
import { usePhoneListens } from './phone-listens.ts';
import { KEEP_ON_PHONE_BROWSER, KEEP_ON_PHONE_NONE, KEEP_ON_PHONE_PRIVATE } from './voice-engine-choice.tsx';

export function KeepOnPhoneRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const listens = usePhoneListens();
  return (
    <SettingRow
      settingId="voice-mode-on-phone"
      name="Keep audio on this phone"
      hint="Voice mode uses this phone's own speech"
      dataAttributes={{ 'data-voice-phone-listens': listens }}
      explanation={
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0">
            Off, voice mode listens and speaks on your machine, which is faster and uses bigger models.
          </p>
          <p className="m-0" data-voice-keep-on-phone-promise={listens}>
            {listens === 'own'
              ? KEEP_ON_PHONE_PRIVATE
              : listens === 'browser'
                ? KEEP_ON_PHONE_BROWSER
                : KEEP_ON_PHONE_NONE}
          </p>
        </div>
      }
      control={labelId => (
        <SettingSwitch
          checked={settings.voiceModeOnPhone}
          labelledBy={labelId}
          onChange={voiceModeOnPhone => update({ voiceModeOnPhone })}
        />
      )}
    />
  );
}
