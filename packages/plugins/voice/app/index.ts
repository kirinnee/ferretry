import { forSubject } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { provideOpusWorker } from './lib/stream/opus-env.ts';
import { voiceSurfaces } from './surfaces.tsx';
import { speedupKeyPanel } from './features/speedups/key-row.tsx';

/**
 * Voice's app half (§2.3): the Audio settings tabs (Dictation, Read aloud, Voice mode, Voice clean-up) and the Speed-up keys tabs, the composer's dictation control, "Read aloud" in an
 * assistant message's footer, "Read replies aloud" above the composer, the machine's own Voice step in New machine setup (speech, reply voice, a test of each), and the first run's two client steps: Voice ("How should this device hear you?", the engine cards) and Speed-ups
 * (the device-held keys, only after a local engine was picked), each drawn only for its own step.
 */
export default implementApp(manifest, {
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
