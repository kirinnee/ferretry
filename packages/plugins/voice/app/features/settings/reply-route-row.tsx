/**
 * Settings › Voice › Voice mode › "Reply audio route": whether the reply voice plays straight into the page's one `<audio>` element
 * (Direct, the default) or goes through a local peer-connection pair inside the page first (Loopback), which every browser's echo
 * canceller references. This device's own choice, kept in this browser; it applies the next time voice mode is turned on.
 * `registerReplyRoute` puts the row in the voice-mode settings slot; nothing else knows it exists.
 */
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { voiceModeSettingsRows } from '../../lib/voice-mode/slots.tsx';
import { Segmented, SettingRow } from '../../shell-voice.ts';

const OPTIONS = [
  { id: 'direct', label: 'Direct' },
  { id: 'loopback', label: 'Loopback' },
] as const;

function ReplyRouteRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  return (
    <SettingRow
      settingId="voice-mode-reply-route"
      name="Reply audio route"
      hint="Loopback may stop the ferret hearing itself on a phone. It adds a little delay. It applies the next time you turn voice mode on."
      explanation="Direct plays the reply as it is. Loopback sends it through a connection that never leaves this page (no network, nothing sent to your machine or any server) so the phone's echo canceller can hear it. If the connection cannot be made, the reply plays direct and the voice log says so. This is this device's choice only."
      dataAttributes={{ 'data-voice-reply-route': settings.replyRoute }}
      wide
    >
      <div className="fy-vs-body">
        <Segmented
          label="Reply audio route"
          value={settings.replyRoute}
          options={OPTIONS}
          onChange={replyRoute => update({ replyRoute })}
        />
      </div>
    </SettingRow>
  );
}

/** Puts the row in Settings. Returns the call that takes it out again. */
export function registerReplyRoute(): () => void {
  return voiceModeSettingsRows.register('reply-route', () => <ReplyRouteRow />, 120);
}
