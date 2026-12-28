/**
 * The dictation halves of the voice surfaces: Settings › Audio › Dictation / Read aloud, and the dictation control in the
 * composer's tools slot. They read the page's voice store from context (`StoreProvider`, set by the surfaces' boundary),
 * so they live apart from `surfaces.tsx`, which only wires boundaries and the voice-mode store.
 */
import type { DaemonConnection } from './shell-voice.ts';
import { useComposerDraft } from '@ferretry/app';
import { DictationControl } from './components/dictation-control.tsx';
import { DictationDebugSettings } from './features/settings/dictation-debug-settings.tsx';
import { DictationSettings } from './features/settings/dictation-settings.tsx';
import { TranscriptionLogSettings } from './features/settings/transcription-log-settings.tsx';
import { useSttSettings } from './hooks/use-stt-settings.ts';
import { useSttSettingsStore } from './lib/voice-store.tsx';
import { SettingGroup } from './shell-voice.ts';

/** Settings › Audio › Dictation (`input`) or Read aloud (`reply`): the microphone and engine, what it learns, the log it keeps. */
export function DictationSettingsBody({
  part,
  daemon,
}: {
  readonly part: 'input' | 'reply';
  readonly daemon: DaemonConnection;
}) {
  const stt = useSttSettingsStore();
  if (stt === null) return null;
  return <DictationSettingsSections store={stt} part={part} daemon={daemon} />;
}

function DictationSettingsSections({
  store: sttStore,
  part,
  daemon,
}: {
  readonly store: NonNullable<ReturnType<typeof useSttSettingsStore>>;
  readonly part: 'input' | 'reply';
  readonly daemon: DaemonConnection;
}) {
  const dictation = useSttSettings(sttStore);
  return (
    <div className="fy-vs">
      <DictationSettings {...dictation} daemon={daemon} part={part} />
      {part === 'reply' ? null : (
        <SettingGroup label="Privacy and debugging">
          <TranscriptionLogSettings />
          <DictationDebugSettings />
        </SettingGroup>
      )}
    </div>
  );
}

/** The dictation mic in the composer's tools slot, over the composer's own draft. */
export function DictationPanelBody({
  subject,
  daemon,
}: {
  readonly subject?: string;
  readonly daemon: DaemonConnection;
}) {
  const stt = useSttSettingsStore();
  const binding = useComposerDraft();
  if (stt === null || binding === null) return null;
  return <DictationPanelControl store={stt} binding={binding} subject={subject} daemon={daemon} />;
}

function DictationPanelControl({
  store: sttStore,
  binding,
  subject,
  daemon,
}: {
  readonly store: NonNullable<ReturnType<typeof useSttSettingsStore>>;
  readonly binding: NonNullable<ReturnType<typeof useComposerDraft>>;
  readonly subject?: string | undefined;
  readonly daemon: DaemonConnection;
}) {
  const { settings } = useSttSettings(sttStore);
  const sessionId = subject ?? binding.ferretId;
  return (
    <DictationControl
      daemon={daemon}
      {...(sessionId === undefined ? {} : { sessionId })}
      {...(binding.readConversation === undefined ? {} : { readConversation: binding.readConversation })}
      {...(binding.keepWords === undefined ? {} : { keepWords: binding.keepWords })}
      draft={binding.draft}
      {...(binding.selectionRef === undefined ? {} : { selectionRef: binding.selectionRef })}
      {...(binding.composerRef === undefined ? {} : { composerRef: binding.composerRef })}
      onDraftChange={binding.onDraftChange}
      settings={settings}
    />
  );
}
