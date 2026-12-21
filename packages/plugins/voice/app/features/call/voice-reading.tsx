/**
 * WHAT VOICE MODE READS OF A CHAT, from the rows, the turn and what the ferret waits on: each `<voice>` line as the ferret
 * finishes it, and at the end of the turn what was not said live. One hook for its two callers: the chat's own panel above
 * the composer, and the page's call host, which reads the call's ferret while the owner is anywhere in the app.
 */
import type { ConversationAboveComposerProps } from '@ferretry/plugin-conversation/contract';
import { type AutoReadHandle, useAutoRead } from '../../hooks/use-auto-read.ts';
import { useLiveVoiceLines } from '../../hooks/use-live-voice-lines.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { needsInputOf } from '../../lib/voice-chat/reply-picker.ts';
import { useVoiceMode, type VoiceModeStore } from '../../lib/voice-mode/voice-mode-store.ts';
import { useDocumentVisible } from '../../shell-voice.ts';

export function useVoiceReading(
  voiceMode: VoiceModeStore,
  subject: string,
  { rows, turn, needsInput, sends }: ConversationAboveComposerProps,
  /** The chat is not on screen: a tap or a key is the person using another page, not asking for quiet. */
  away = false,
): AutoReadHandle {
  const voiceModeOn = useVoiceMode(voiceMode, subject).active;
  // Voice mode speaks each `<voice>` line as the ferret finishes it; the reading at the end of the turn skips what was said.
  const lines = useLiveVoiceLines({
    active: voiceModeOn,
    rows,
    live: turn.live,
    visible: useDocumentVisible(),
    // "Speak progress" is off by default: only the opener and the answer are said, never the progress lines between them (owner 2026-12-13).
    speakProgress: useLiveVoiceSettings(useDeviceVoiceSettingsStore()).settings.speakProgress,
    working: turn.state === 'working',
    turnAt: turn.at,
    sink: () => voiceMode.live(subject),
    onCut: listener => voiceMode.onCut(subject, listener),
  });
  return useAutoRead({
    scope: subject,
    entries: rows,
    authoritative: turn.live,
    // Voice mode reads the replies aloud whatever the device's Auto-read switch says: hands-free has no other way to hear them.
    forced: voiceModeOn,
    unsaid: lines.unsaid,
    turn: turn.state,
    turnStateAt: turn.at,
    question: needsInputOf(needsInput),
    sends,
    ...(away ? { tapStops: false } : {}),
  });
}
