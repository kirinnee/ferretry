import { forSubject, provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { CONVERSATION_READING_MARK_HOOK } from '@ferretry/plugin-conversation/contract';
import manifest from '../manifest.ts';
import { provideOpusWorker } from './lib/stream/opus-env.ts';
import { createCallBoard } from './features/call/call-board.ts';
import { callHostView } from './features/call/call-host.tsx';
import { voiceSettingBindings } from './features/chat-settings/setting-bindings.ts';
import { LiveVoiceSettingsStore } from './lib/voice-chat/live-settings.ts';
import { SttSettingsStore } from './lib/stt/stt-settings.ts';
import { browserStorage } from './lib/voice-store.tsx';
import { createVoiceModeStore } from './lib/voice-mode/voice-mode-store.ts';
import { voiceSurfaces } from './surfaces.tsx';
import { readingMark } from './lib/voice-chat/reading-mark.ts';
import { speedupKeyPanel } from './features/speedups/key-row.tsx';

/**
 * This device's voice settings, one store for the page: a store per machine would each hold its own copy and write it back
 * over a choice made through another (Settings of one machine, the setting card in a chat of the next).
 */
const liveVoice = new LiveVoiceSettingsStore(browserStorage());

/** This device's dictation settings, one store for the page for the same reason: an engine chosen on one machine's page is chosen for all. */
const stt = new SttSettingsStore(browserStorage());

/** The page's one voice call: every machine's surfaces and call host share it, so one call is on at a time. */
const calls = createCallBoard(createVoiceModeStore());

/**
 * Voice's app half (§2.3): the Audio settings tabs (Dictation, Read aloud, Voice mode, Voice clean-up) and the Speed-up keys tabs, the composer's dictation control, "Read aloud" in an
 * assistant message's footer, "Read replies aloud" above the composer, the machine's own Voice step in New machine setup (speech, reply voice, a test of each), and the first run's two client steps: Voice ("How should this device hear you?", the engine cards) and Speed-ups
 * (the device-held keys, only after a local engine was picked), each drawn only for its own step.
 */
const voiceApp = implementApp(manifest, {
  build: ({ client }) => {
    const {
      VoiceTab,
      VoiceReplyTab,
      VoiceModeTab,
      SpeedupKeysTab,
      VoiceCleanupTab,
      SpeedupsTab,
      DictationPanel,
      ReadAloudPanel,
      AutoReadPanel,
      VoiceModeButtonPanel,
      VoiceMarkersPanel,
      VoiceModePanel,
      VoiceStepPanel,
      MachineVoiceStepPanel,
      SpeedupsStepPanel,
    } = voiceSurfaces(client, {
      loadSpeechAssets: async () => (await import('./speech-assets.ts')).speechAssets,
      board: calls,
      liveVoice,
      stt,
    });
    // The WebAssembly Opus worker's built URL, read only when a browser without WebCodecs Opus needs it.
    provideOpusWorker(async () => (await import('./opus-assets.ts')).opusWorkerUrl);
    return {
      settings: {
        voice: VoiceTab,
        'voice-reply': VoiceReplyTab,
        'voice-mode': VoiceModeTab,
        'voice-cleanup': VoiceCleanupTab,
        'speedup-keys': SpeedupKeysTab,
        speedups: SpeedupsTab,
      },
      panels: {
        dictation: DictationPanel,
        'read-aloud': ReadAloudPanel,
        'voice-markers': VoiceMarkersPanel,
        'auto-read': AutoReadPanel,
        'voice-mode-button': VoiceModeButtonPanel,
        'voice-mode': VoiceModePanel,
        'speedup-key': speedupKeyPanel(client),
        'onboarding-speedups': forSubject('voice.speedups', SpeedupsStepPanel),
        'onboarding-voice': forSubject('voice.voice', VoiceStepPanel),
        'onboarding-machine-voice': forSubject('voice.machine', MachineVoiceStepPanel),
      },
    };
  },
});

// Conversation's spoken lines draw the words the reply voice has said (`conversation.reading-mark`): the one store the reading feeds.
export default provideToShell(voiceApp, {
  hooks: { [CONVERSATION_READING_MARK_HOOK]: () => readingMark },
  // What a person asks a ferret for ("my voice is too fast"), bound to this device's own settings.
  settings: () => voiceSettingBindings({ store: liveVoice, inCall: () => calls.live() !== undefined }),
  // The voice call runs here, once per machine at the frame root, so it goes on whatever page is open.
  background: { call: callHostView(calls, liveVoice) },
  // The yes to dictating on a computer goes with its pairing.
  forget: daemon => stt.forgetComputer(daemon),
});
