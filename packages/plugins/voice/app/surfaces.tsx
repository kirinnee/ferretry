/**
 * The voice plugin's surfaces: the Voice and Speed-ups settings tabs, the dictation control that sits in the
 * composer's tools slot and Read aloud in an assistant message's footer. Each is wrapped in a boundary that gives it the plugin client and this device's voice stores.
 */

import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState } from 'react';
import { daemonOfClient, MachineOfflineLine, useMachineBack } from '@ferretry/app';
import { WaitsForYourOk } from '@ferretry/app/ui';
import type {
  ConversationAboveComposerProps,
  ConversationComposerProps,
  ConversationRowBodyProps,
  ConversationRowProps,
} from '@ferretry/plugin-conversation/contract';
import { type CallBoard, createCallBoard } from './features/call/call-board.ts';
import { ReadingPanel } from './features/call/reading-panel.tsx';
import { VOICE_FILE } from './features/fleet/setup/voice-default.ts';
import { VoiceMarkerBody } from './components/voice-markers.tsx';
import { VoiceModeButton } from './components/voice-mode-button.tsx';
import { registerReplySpeed } from './features/reply-speed/reply-speed-control.tsx';
import { registerEarcons } from './features/settings/earcon-row.tsx';
import { registerReplyRoute } from './features/settings/reply-route-row.tsx';
import { registerSpeakerLock } from './features/speaker-lock/speaker-lock.tsx';
import { VoiceModeSlot } from './components/voice-mode-panel.tsx';
import { ReadAloudControl } from './components/read-aloud.tsx';
import { VoiceModeSettings } from './features/settings/voice-mode-settings.tsx';
import { SpeedupKeysSettings } from './features/settings/speedup-keys-settings.tsx';
import { VoiceCleanupSettings } from './features/settings/voice-cleanup-settings.tsx';
import {
  MachineVoiceStepContainer,
  SpeedupsStepContainer,
  VoiceStepContainer,
} from './features/onboarding/step-panels.tsx';
import { SpeedupsSurface } from './features/speedups/speedups-surface.tsx';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from './hooks/use-live-voice-settings.ts';
import type { SpeechAssets } from './lib/stt/on-device-voices.ts';
import type { SttSettingsStore } from './lib/stt/stt-settings.ts';
import type { LiveVoiceSettingsStore } from './lib/voice-chat/live-settings.ts';
import { createVoiceModeStore, useVoiceMode } from './lib/voice-mode/voice-mode-store.ts';
import { createVoiceStore, StoreProvider, type VoiceStore } from './lib/voice-store.tsx';
import { DictationPanelBody, DictationSettingsBody } from './surfaces-dictation.tsx';
import { daemonConnection, useOverlayOwnChat, VoiceClientProvider } from './shell-voice.ts';

/** The daemon every call goes to is the one the shell's client is for; the connection only carries an identity. */
const THIS_DAEMON = daemonConnection({
  daemonId: 'this-daemon',
  baseUrl: 'https://this-daemon.invalid',
  deviceId: 'this-device',
});

/** What the build supplies to the page's one voice store. */
export interface VoiceSurfaceOptions {
  /** The page's call board, shared by every machine's surfaces and its call host; absent (a suite), one of their own. */
  readonly board?: CallBoard;
  /** The page's one store of this device's voice settings (`features/chat-settings` writes it too); absent (a suite), their own. */
  readonly liveVoice?: LiveVoiceSettingsStore;
  /** The page's one store of this device's dictation settings; absent (a suite), their own. */
  readonly stt?: SttSettingsStore;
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
  /** The page's one call, and which ferrets are in voice mode: the button starts it, the call host runs it. */
  const board = options.board ?? createCallBoard(createVoiceModeStore());
  const voiceMode = board.voiceMode;
  const call = { board, daemon: daemonOfClient(client as never) ?? '' };
  registerEarcons(voiceMode);
  registerReplyRoute();
  registerReplySpeed();
  registerSpeakerLock(voiceMode);
  let held: VoiceStore | undefined;
  let loading: Promise<VoiceStore> | undefined;
  const build = (speechAssets: SpeechAssets | null | undefined): VoiceStore => {
    held ??= createVoiceStore({
      ...(speechAssets === undefined ? {} : { speechAssets }),
      ...(options.liveVoice === undefined ? {} : { liveVoice: options.liveVoice }),
      ...(options.stt === undefined ? {} : { stt: options.stt }),
    });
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

  /** Every one of these pages saves into `voice.yaml`: what waits in it is said once per page, with its one Decide. */
  const HeldVoiceFile = () => <WaitsForYourOk daemon={call.daemon} file={VOICE_FILE} />;

  const VoiceTab = () => (
    <Boundary>
      <HeldVoiceFile />
      <DictationSettingsBody part="input" daemon={THIS_DAEMON} />
    </Boundary>
  );

  /** Settings › Audio › Read aloud: whether and how replies are spoken. */
  const VoiceReplyTab = () => (
    <Boundary>
      <HeldVoiceFile />
      <DictationSettingsBody part="reply" daemon={THIS_DAEMON} />
    </Boundary>
  );

  /** Settings › Audio › Voice mode: the speech engine this machine runs, the reply voice and the phone option. */
  const VoiceModeTab = () => {
    const { away, back } = useMachineBack(call.daemon);
    return (
      <Boundary>
        <div className="fy-vs">
          <MachineOfflineLine daemon={call.daemon} away={away} />
          <HeldVoiceFile />
          <VoiceModeSettings connection={THIS_DAEMON} away={away} backSignal={back} />
        </div>
      </Boundary>
    );
  };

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
        <HeldVoiceFile />
        <VoiceCleanupSettings daemon={THIS_DAEMON} />
      </div>
    </Boundary>
  );

  const SpeedupsTab = () => (
    <Boundary>
      <SpeedupsSurface connection={THIS_DAEMON} />
    </Boundary>
  );

  // First run's two client steps and the machine's own voice step (Onboarding's steps screen hands each its host as `props.step`).
  // The client Voice step is this device's dictation alone: the machine's speech and reply voice are the machine step's.
  const VoiceStepPanel = (props: PanelProps) => (
    <Boundary>
      <VoiceStepContainer step={props.step} />
    </Boundary>
  );
  const MachineVoiceStepPanel = (props: PanelProps) => (
    <Boundary>
      <HeldVoiceFile />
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
    return voiceModeOn ? null : <DictationPanelBody {...props} daemon={THIS_DAEMON} />;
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
        <ReadingPanel board={board} needsInput={needsInput} rows={rows} sends={sends} subject={subject} turn={turn} />
      </Boundary>
    );

  function VoiceModeButtonBody({ subject }: { readonly subject: string }) {
    // In an agenda item's box stands only the icon that STARTS a call. A running call's keys there would make it a voice box: a picture
    // added to the answer would be sent at once (send-files-at-once.ts). The call bar over the item has Mute and End.
    const inItem = useOverlayOwnChat() !== undefined;
    const { active } = useVoiceMode(voiceMode, subject);
    if (inItem && active) return null;
    return <VoiceModeButton call={call} client={client} ferretId={subject} store={voiceMode} />;
  }

  /** The Voice mode button in the composer's tools (`composer.tools`), for this ferret only. */
  const VoiceModeButtonPanel = ({ subject }: { readonly subject?: string }) =>
    subject === undefined ? null : (
      <Boundary>
        <VoiceModeButtonBody subject={subject} />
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
        call={call}
        client={client}
        fallback={fallback as ReactNode}
        ferretId={subject}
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
