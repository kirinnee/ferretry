/**
 * "How strict" (Settings › Voice mode, under "Only my voice", only while that is on): Loose, Normal or Strict. Normal is the lock as it
 * has always been. This device's choice, kept in this browser beside the other voice settings; the small lock during a call shows
 * and sets the same one. A change during a call counts from the next sentence (`speaker-lock.tsx` tells the machine).
 */
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { Segmented, SettingRow } from '../../shell-voice.ts';
import { LEVEL_COUNTS_FROM, LOCK_LEVELS } from './lock-level.ts';

const OPTIONS = LOCK_LEVELS.map(({ level, label }) => ({ id: level, label }));

export function StrictnessRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  if (!settings.lockToMyVoice) return null;
  const line = LOCK_LEVELS.find(choice => choice.level === settings.lockLevel)?.line;
  return (
    <SettingRow
      settingId="voice-mode-speaker-strictness"
      name="How strict"
      hint={`${line ?? ''} ${LEVEL_COUNTS_FROM}`}
      dataAttributes={{ 'data-lock-level': settings.lockLevel }}
      wide
    >
      <div className="fy-vs-body">
        <Segmented
          label="How strict"
          value={settings.lockLevel}
          options={OPTIONS}
          onChange={lockLevel => update({ lockLevel })}
        />
      </div>
    </SettingRow>
  );
}
