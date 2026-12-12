/**
 * "Pause before sending": how long you may stop talking before voice mode sends your turn. Quick (1 s) is the default;
 * Normal and Thinker wait longer for people who pause mid-thought. This device's own choice, kept in this browser; voice mode
 * sends it as `style` on every stream it starts, and the machine reads the seconds from `PAUSE_STYLES`.
 */
import { PAUSE_STYLES, type PauseStyle } from '../../../contract/index.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { Segmented, SettingRow } from '../../shell-voice.ts';

const NAMES: Readonly<Record<PauseStyle, string>> = { quick: 'Quick', normal: 'Normal', thinker: 'Thinker' };

/** `Quick (1 s)`, `Normal (1.5 s)`, `Thinker (2.5 s)`: the seconds come from the one table the machine reads. */
const OPTIONS = (Object.keys(PAUSE_STYLES) as PauseStyle[]).map(id => ({
  id,
  label: `${NAMES[id]} (${PAUSE_STYLES[id] / 1000}\u00a0s)`,
}));

export function PauseRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  return (
    <SettingRow
      settingId="voice-mode-pause"
      name="Pause before sending"
      hint="How long you can stop talking before voice mode sends what you said. It applies the next time you turn voice mode on."
      dataAttributes={{ 'data-voice-pause': settings.pauseStyle }}
      wide
    >
      <div className="fy-vs-body">
        <Segmented
          label="Pause before sending"
          value={settings.pauseStyle}
          options={OPTIONS}
          onChange={pauseStyle => update({ pauseStyle })}
        />
      </div>
    </SettingRow>
  );
}
