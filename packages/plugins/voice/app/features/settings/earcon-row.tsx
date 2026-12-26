/**
 * Settings › Voice › Voice mode › "Sounds" (V-4), and the part of voice mode that makes them: a switch for this device, and a
 * component that listens to the open stream and sounds the earcons (`lib/voice-mode/earcon.ts`). `registerEarcons` fills V-0's
 * two empty slots with them; nothing else in voice mode knows they exist.
 */
import { useEffect, useRef } from 'react';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { sharedOutputContext } from '../../lib/stream/media-output.ts';
import { createEarcons, createReadyLimit } from '../../lib/voice-mode/earcon.ts';
import { type PanelSlotProps, voiceModeSettingsRows, voiceModeSlots } from '../../lib/voice-mode/slots.tsx';
import { type VoiceModeStore, useVoiceMode } from '../../lib/voice-mode/voice-mode-store.ts';
import { SettingRow, SettingSwitch } from '../../shell-voice.ts';

/** "Sounds": this device's choice, kept in this browser. On by default. */
function EarconRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  return (
    <SettingRow
      settingId="voice-mode-sounds"
      name="Sounds"
      hint="A soft tick when you can talk, and when your ferret starts on what you said"
      explanation="Short, quiet sounds: one when a call can hear you, one when the machine has heard you and starts working, and one when the first spoken line starts. They never play while you are muted. This is this device's choice only."
      control={labelId => (
        <SettingSwitch
          checked={settings.voiceModeSounds}
          labelledBy={labelId}
          onChange={voiceModeSounds => update({ voiceModeSounds })}
        />
      )}
    />
  );
}

/** "Speak progress": this device's choice, kept in this browser. Off by default: a line is said as it closes; only narration a tool call already followed is skipped. */
function SpeakProgressRow() {
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  return (
    <SettingRow
      settingId="voice-mode-speak-progress"
      name="Speak progress"
      hint="Also say narration that a tool call already followed"
      explanation="Off (the default): each spoken line is said as soon as it is written, and only narration that a tool call already followed when it arrived is skipped. On: that narration is said too. This is this device's choice only."
      control={labelId => (
        <SettingSwitch
          checked={settings.speakProgress}
          labelledBy={labelId}
          onChange={speakProgress => update({ speakProgress })}
        />
      )}
    />
  );
}

/** Draws nothing: while a stream is open for the panel it listens for the three moments and sounds them. */
function EarconListener({
  ferretId,
  stream,
  store,
  mayTickReady,
}: PanelSlotProps & { readonly store: VoiceModeStore; readonly mayTickReady: (call: string) => boolean }) {
  const { settings } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const { muted, session } = useVoiceMode(store, ferretId);
  // Read at the moment of the sound, not at the render that set the listener up.
  const live = useRef({ enabled: settings.voiceModeSounds, muted, session });
  live.current = { enabled: settings.voiceModeSounds, muted, session };
  useEffect(() => {
    if (stream === null) return;
    const earcons = createEarcons({
      context: sharedOutputContext,
      enabled: () => live.current.enabled,
      muted: () => live.current.muted,
      mayTickReady: () => mayTickReady(live.current.session),
    });
    const offState = stream.onTurnState(earcons.turnState);
    const offHearing = stream.onHearing(earcons.micHearing);
    const offLine = stream.onFirstLine(() => earcons.firstLine());
    return () => {
      offState();
      offHearing();
      offLine();
    };
  }, [stream, mayTickReady]);
  return null;
}

/** Puts the Sounds row in Settings and the listener in the voice-mode panel. Returns the call that takes both out again. */
export function registerEarcons(store: VoiceModeStore, now: () => number = () => performance.now()): () => void {
  const mayTickReady = createReadyLimit(now);
  const offRow = voiceModeSettingsRows.register('earcons', () => <EarconRow />, 100);
  const offProgress = voiceModeSettingsRows.register('speak-progress', () => <SpeakProgressRow />, 110);
  const offListener = voiceModeSlots.banner.register(
    'earcons',
    props => <EarconListener {...props} mayTickReady={mayTickReady} store={store} />,
    100,
  );
  return () => {
    offRow();
    offProgress();
    offListener();
  };
}
