import { forSubject, provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { CONVERSATION_READING_MARK_HOOK } from '@ferretry/plugin-conversation/contract';
import manifest from '../manifest.ts';
import { provideOpusWorker } from './lib/stream/opus-env.ts';
import { provideMicWorklet } from './lib/stream/mic-source.ts';
import { createCallBoard } from './features/call/call-board.ts';
import { callHostView } from './features/call/call-host.tsx';
import { createVoiceModeStore } from './lib/voice-mode/voice-mode-store.ts';
import { voiceSurfaces } from './surfaces.tsx';
import { readingMark } from './lib/voice-chat/reading-mark.ts';
import { speedupKeyPanel } from './features/speedups/key-row.tsx';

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
    });
    // The WebAssembly Opus worker's built URL, read only when a browser without WebCodecs Opus needs it.
    provideOpusWorker(async () => (await import('./opus-assets.ts')).opusWorkerUrl);
    // The microphone's AudioWorklet script's built URL, read only when voice mode opens the microphone in Chrome or Edge.
    provideMicWorklet(
      async () => (await import('./mic-worklet-assets.ts')).micWorkletUrl,
      line => console.info(line),
    );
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
  // The voice call runs here, once per machine at the frame root, so it goes on whatever page is open.
  background: { call: callHostView(calls) },
});
