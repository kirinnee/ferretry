/**
 * The voice plugin's surfaces: the Voice and Speed-ups settings tabs, the dictation control that sits in the
 * composer's tools slot and Read aloud in an assistant message's footer. Each is wrapped in a boundary that gives it the plugin client and this device's voice stores.
 */

import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import type {
  ConversationAboveComposerProps,
  ConversationComposerProps,
  ConversationRowBodyProps,
  ConversationRowProps,
} from '@ferretry/plugin-conversation/contract';
import { AutoReadChip } from './components/auto-read-chip.tsx';
import { VoiceMarkerBody } from './components/voice-markers.tsx';
import { LiveDraftBubbles } from './components/live-draft.tsx';
import { VoiceModeButton } from './components/voice-mode-button.tsx';
import { registerEarcons } from './features/settings/earcon-row.tsx';
import { registerAck } from './lib/voice-mode/ack-listener.tsx';
import { type PhoneSlotProps, VoiceModeSlot } from './components/voice-mode-panel.tsx';
import { PhoneSession } from './components/voice-mode-phone.tsx';
import { DictationControl } from './components/dictation-control.tsx';
import { ReadAloudControl } from './components/read-aloud.tsx';
import { DictationDebugSettings } from './features/settings/dictation-debug-settings.tsx';
import { DictationSettings } from './features/settings/dictation-settings.tsx';
import { VoiceModeSettings } from './features/settings/voice-mode-settings.tsx';
import { SpeedupKeysSettings } from './features/settings/speedup-keys-settings.tsx';
import { VoiceCleanupSettings } from './features/settings/voice-cleanup-settings.tsx';
import { TranscriptionLogSettings } from './features/settings/transcription-log-settings.tsx';
import {
  MachineVoiceStepContainer,
  SpeedupsStepContainer,
  VoiceStepContainer,
} from './features/onboarding/step-panels.tsx';
import { SpeedupsSurface } from './features/speedups/speedups-surface.tsx';
import { useAutoRead } from './hooks/use-auto-read.ts';
import { useLiveVoiceLines } from './hooks/use-live-voice-lines.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from './hooks/use-live-voice-settings.ts';
import { useSttSettings } from './hooks/use-stt-settings.ts';
import { needsInputOf } from './lib/voice-chat/reply-picker.ts';
import type { SpeechAssets } from './lib/stt/on-device-voices.ts';
import { createVoiceModeStore, useVoiceMode } from './lib/voice-mode/voice-mode-store.ts';
import {
  createVoiceStore,
  StoreProvider,
  useOnDeviceVoices,
  useSttSettingsStore,
  type VoiceStore,
} from './lib/voice-store.tsx';
import { browserRecognitionProvider } from './lib/stt/browser-recognition.ts';
import { phoneListenerSettings, usesBrowserDefault } from './lib/voice-mode/phone-listener.ts';
import { useComposerDraft } from '@ferretry/app';
import { daemonConnection, SettingGroup, useDocumentVisible, VoiceClientProvider } from './shell-voice.ts';

/** The daemon every call goes to is the one the shell's client is for; the connection only carries an identity. */
const THIS_DAEMON = daemonConnection({
  daemonId: 'this-daemon',
  baseUrl: 'https://this-daemon.invalid',
  deviceId: 'this-device',
});

/** What the build supplies to the page's one voice store. */
export interface VoiceSurfaceOptions {
  /** Where the build put each on-device engine's worker and binary; absent, every on-device engine reads "built without". */
  readonly speechAssets?: SpeechAssets | null;
  /**
   * The same, read from the bundler's module when the page first needs a voice. A dynamic import, because
   * `speech-assets.ts` names `?worker&url` queries only a bundler resolves: a plain import would stop every suite
   * that loads the real app halves. A load that fails leaves the engines reading "built without", with the reason logged.
   */
  readonly loadSpeechAssets?: () => Promise<SpeechAssets | null>;
}

/** Builds the surfaces over one plugin client and ONE voice store for the page. */
export function voiceSurfaces(client: PluginClient, options: VoiceSurfaceOptions = {}) {
  /** Which ferrets this page is in voice mode with: the button starts it, the panel in front of the composer runs it. */
  const voiceMode = createVoiceModeStore();
  registerEarcons(voiceMode);
  registerAck({ store: voiceMode });
  let held: VoiceStore | undefined;
  let loading: Promise<VoiceStore> | undefined;
  const build = (speechAssets: SpeechAssets | null | undefined): VoiceStore => {
    held ??= createVoiceStore(speechAssets === undefined ? {} : { speechAssets });
    return held;
  };
  /** The page's store at once when its assets are in hand; `undefined` while they are still being loaded. */
  const ready = (): VoiceStore | undefined => {
    if (held !== undefined) return held;
    return options.loadSpeechAssets === undefined ? build(options.speechAssets) : undefined;
  };
  const whenReady = (): Promise<VoiceStore> => {
    loading ??= (options.loadSpeechAssets?.() ?? Promise.resolve(options.speechAssets)).then(
      assets => build(assets),
      (failure: unknown) => {
        console.warn(`voice: the on-device speech assets could not be loaded: ${String(failure)}`);
        return build(null);
      },
    );
    return loading;
  };

  function Boundary({ children }: { readonly children?: ReactNode }) {
    const [created, setCreated] = useState<VoiceStore | undefined>(ready);
    useEffect(() => {
      if (created !== undefined) return undefined;
      let live = true;
      void whenReady().then(store => {
        if (live) setCreated(store);
      });
      return () => {
        live = false;
      };
    }, [created]);
    if (created === undefined) return null;
    return (
      <VoiceClientProvider client={client}>
        <StoreProvider store={created}>{children}</StoreProvider>
      </VoiceClientProvider>
    );
  }

  /** Settings › Audio › Dictation: the microphone and engine, what it learns, the log it keeps. */
  function DictationSettingsBody({ part }: { readonly part: 'input' | 'reply' }) {
    const stt = useSttSettingsStore();
    if (stt === null) return null;
    return <DictationSettingsSections store={stt} part={part} />;
  }

  function DictationSettingsSections({
    store: sttStore,
    part,
  }: {
    readonly store: NonNullable<ReturnType<typeof useSttSettingsStore>>;
    readonly part: 'input' | 'reply';
  }) {
    const dictation = useSttSettings(sttStore);
    return (
      <div className="fy-vs">
        <DictationSettings {...dictation} daemon={THIS_DAEMON} part={part} />
        {part === 'reply' ? null : (
          <SettingGroup label="Privacy and debugging">
            <TranscriptionLogSettings />
            <DictationDebugSettings />
          </SettingGroup>
        )}
      </div>
    );
  }

  const VoiceTab = () => (
    <Boundary>
      <DictationSettingsBody part="input" />
    </Boundary>
  );

  /** Settings › Audio › Read aloud: whether and how replies are spoken. */
  const VoiceReplyTab = () => (
    <Boundary>
      <DictationSettingsBody part="reply" />
    </Boundary>
  );

  /** Settings › Audio › Voice mode: the speech engine this machine runs, the reply voice and the phone option. */
  const VoiceModeTab = () => (
    <Boundary>
      <div className="fy-vs">
        <VoiceModeSettings connection={THIS_DAEMON} />
      </div>
    </Boundary>
  );

  /** Settings › Speed-up keys › This browser: the Groq and Cerebras keys this browser holds. */
  const SpeedupKeysTab = () => (
    <Boundary>
      <div className="fy-vs">
        <SpeedupKeysSettings />
      </div>
    </Boundary>
  );

  const VoiceCleanupTab = () => (
    <Boundary>
      <div className="fy-vs">
        <VoiceCleanupSettings daemon={THIS_DAEMON} />
      </div>
    </Boundary>
  );

  const SpeedupsTab = () => (
    <Boundary>
      <SpeedupsSurface connection={THIS_DAEMON} />
    </Boundary>
  );

  function DictationPanelBody({ subject }: { readonly subject?: string }) {
    const stt = useSttSettingsStore();
    const binding = useComposerDraft();
    if (stt === null || binding === null) return null;
    return <DictationPanelControl store={stt} binding={binding} subject={subject} />;
  }

  function DictationPanelControl({
    store: sttStore,
    binding,
    subject,
  }: {
    readonly store: NonNullable<ReturnType<typeof useSttSettingsStore>>;
    readonly binding: NonNullable<ReturnType<typeof useComposerDraft>>;
    readonly subject?: string | undefined;
  }) {
    const { settings } = useSttSettings(sttStore);
    const sessionId = subject ?? binding.ferretId;
    return (
      <DictationControl
        daemon={THIS_DAEMON}
        {...(sessionId === undefined ? {} : { sessionId })}
        {...(binding.readConversation === undefined ? {} : { readConversation: binding.readConversation })}
        draft={binding.draft}
        {...(binding.selectionRef === undefined ? {} : { selectionRef: binding.selectionRef })}
        {...(binding.composerRef === undefined ? {} : { composerRef: binding.composerRef })}
        onDraftChange={binding.onDraftChange}
        settings={settings}
      />
    );
  }

  // First run's two client steps and the machine's own voice step (Onboarding's steps screen hands each its host as `props.step`).
  // The client Voice step is this device's dictation alone: the machine's speech and reply voice are the machine step's.
  const VoiceStepPanel = (props: PanelProps) => (
    <Boundary>
      <VoiceStepContainer step={props.step} />
    </Boundary>
  );
  const MachineVoiceStepPanel = (props: PanelProps) => (
    <Boundary>
      <MachineVoiceStepContainer step={props.step} daemon={THIS_DAEMON} />
    </Boundary>
  );
  const SpeedupsStepPanel = (props: PanelProps) => (
    <Boundary>
      <SpeedupsStepContainer step={props.step} />
    </Boundary>
  );

  /** While voice mode is on with this ferret the dictation mic is not drawn: the whole composer is voice's (the Talk controls say what is left). */
  function DictationGate(props: { readonly subject?: string }) {
    const voiceModeOn = useVoiceMode(voiceMode, props.subject ?? '').active;
    return voiceModeOn ? null : <DictationPanelBody {...props} />;
  }

  const DictationPanel = (props: { readonly subject?: string }) => (
    <Boundary>
      <DictationGate {...props} />
    </Boundary>
  );

  /** The button is opt-in (Settings › Voice › "Show Read aloud on each reply"): nothing is drawn until this device turns it on. */
  function ReadAloudGate({ entryId, text }: { readonly entryId: string; readonly text: string }) {
    const { settings } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
    return settings.readAloudButton ? <ReadAloudControl entryId={entryId} text={text} /> : null;
  }

  /**
   * "Read aloud" on an assistant message (`conversation.row-actions`): the chat hands the row, and only an assistant's own
   * words are read. The text is the daemon's redacted reading of the transcript, which is what the voice speaks.
   */
  const ReadAloudPanel = ({ entry }: { readonly subject?: string } & Partial<ConversationRowProps>) =>
    entry === undefined || entry.kind !== 'assistant' ? null : (
      <Boundary>
        <ReadAloudGate entryId={entry.id} text={entry.text} />
      </Boundary>
    );

  /**
   * A person's own message in the chat (`conversation.row-body`): the voice markers in it (`(voice)`, the cut note) are drawn as quiet
   * chips above the words; any other message is the chat's own words (`fallback`), untouched.
   */
  const VoiceMarkersPanel = ({ entry, fallback }: { readonly subject?: string } & Partial<ConversationRowBodyProps>) =>
    entry === undefined ? null : <VoiceMarkerBody fallback={fallback as ReactNode} text={entry.text} />;

  /**
   * "Read replies aloud" (`conversation.above-composer`): the chat hands the rows, whose turn it is, what the ferret waits
   * on and the send ledger's ids, and the auto-read hook reads a finished reply (or the question a ferret asks) aloud while
   * the device setting is on. It draws the "Reading the reply" chip only while a reading it started is going on.
   */
  function AutoReadPanelBody({
    subject,
    rows,
    turn,
    needsInput,
    sends,
  }: { readonly subject: string } & ConversationAboveComposerProps) {
    const voiceModeState = useVoiceMode(voiceMode, subject);
    const voiceModeOn = voiceModeState.active;
    // Voice mode speaks each `<voice>` line as the ferret finishes it; the reading at the end of the turn skips what was said.
    const lines = useLiveVoiceLines({
      active: voiceModeOn,
      rows,
      live: turn.live,
      visible: useDocumentVisible(),
      sink: () => voiceMode.live(subject),
      onCut: listener => voiceMode.onCut(subject, listener),
      onNewTurn: () => {
        voiceMode.live(subject)?.quiet();
        handle.stop();
      },
    });
    const handle = useAutoRead({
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
    });
    return (
      <>
        <AutoReadChip onStop={handle.stop} reading={handle.reading} />
        {/* What the machine hears while the person talks: grey, at the bottom of the chat, until the real message lands. */}
        <LiveDraftBubbles drafts={voiceModeState.drafts ?? []} rows={rows} />
      </>
    );
  }

  const AutoReadPanel = ({
    subject,
    rows,
    turn,
    needsInput,
    sends,
  }: { readonly subject?: string } & Partial<ConversationAboveComposerProps>) =>
    subject === undefined ||
    rows === undefined ||
    turn === undefined ||
    needsInput === undefined ||
    sends === undefined ? null : (
      <Boundary>
        <AutoReadPanelBody needsInput={needsInput} rows={rows} sends={sends} subject={subject} turn={turn} />
      </Boundary>
    );

  function VoiceModeButtonBody({ subject }: { readonly subject: string }) {
    const { settings } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
    const sttStore = useSttSettingsStore();
    const voices = useOnDeviceVoices();
    /** What this phone can listen with, read when Talk is pressed. */
    const phoneListens = (): 'none' | 'browser' | 'own' => {
      const own = sttStore?.get();
      if (own === undefined) return 'own';
      const used = phoneListenerSettings(own, {
        browserAvailable: browserRecognitionProvider().support.available,
        onDeviceReady: engine => voices?.get(engine)?.getSnapshot().phase === 'installed',
      });
      return used === null ? 'none' : usesBrowserDefault(own, used) ? 'browser' : 'own';
    };
    return (
      <VoiceModeButton
        client={client}
        ferretId={subject}
        keepOnPhone={settings.voiceModeOnPhone}
        phoneListens={phoneListens}
        store={voiceMode}
      />
    );
  }

  /** The Voice mode button in the composer's tools (`composer.tools`), for this ferret only. */
  const VoiceModeButtonPanel = ({ subject }: { readonly subject?: string }) =>
    subject === undefined ? null : (
      <Boundary>
        <VoiceModeButtonBody subject={subject} />
      </Boundary>
    );

  /** Voice mode on this phone's own engine (the fallback), inside the voice stores the dictation engine needs. */
  function PhoneModePanelBody(props: PhoneSlotProps) {
    const sttStore = useSttSettingsStore();
    if (sttStore === null) return null;
    return <PhoneModePanelRun {...props} sttStore={sttStore} />;
  }
  function PhoneModePanelRun({
    sttStore,
    ...props
  }: PhoneSlotProps & { readonly sttStore: NonNullable<ReturnType<typeof useSttSettingsStore>> }) {
    const { settings } = useSttSettings(sttStore);
    const voices = useOnDeviceVoices();
    // The person's own engine when it can run here; else the browser's own speech, which needs no download (B5-26).
    const listening =
      phoneListenerSettings(settings, {
        browserAvailable: browserRecognitionProvider().support.available,
        onDeviceReady: engine => voices?.get(engine)?.getSnapshot().phase === 'installed',
      }) ?? settings;
    return <PhoneSession {...props} client={client} daemon={THIS_DAEMON} settings={listening} />;
  }
  const renderPhone = (props: PhoneSlotProps): ReactNode => (
    <Boundary>
      <PhoneModePanelBody {...props} />
    </Boundary>
  );

  /**
   * Voice mode's panel in front of the composer (`conversation.composer`): the composer as it was while voice mode is off, hidden
   * (never dropped) while it is on. Without a ferret to speak of it hands the composer back as it is.
   */
  const VoiceModePanel = ({
    subject,
    turn,
    fallback,
  }: { readonly subject?: string } & Partial<ConversationComposerProps>) =>
    subject === undefined ? (
      (fallback as ReactNode)
    ) : (
      <VoiceModeSlot
        client={client}
        fallback={fallback as ReactNode}
        ferretId={subject}
        renderPhone={renderPhone}
        store={voiceMode}
        turn={turn}
      />
    );

  return {
    VoiceTab,
    VoiceReplyTab,
    VoiceModeTab,
    SpeedupKeysTab,
    VoiceCleanupTab,
    SpeedupsTab,
    DictationPanel,
    ReadAloudPanel,
    VoiceMarkersPanel,
    AutoReadPanel,
    VoiceModeButtonPanel,
    VoiceModePanel,
    /** Which ferrets this page is in voice mode with (a suite starts one without the button). */
    voiceMode,
    VoiceStepPanel,
    MachineVoiceStepPanel,
    SpeedupsStepPanel,
  };
}
