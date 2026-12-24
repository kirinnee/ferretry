import { VOICE_CONFIG } from '../../contract/index.ts';
import { StateEngineFiles } from '../adapters/state-engine-files.ts';
import { DetectorEngine } from '../lib/engine/detector-engine.ts';
import { SpeechEngine } from '../lib/engine/engine.ts';
import type { SpeechThread } from '../lib/engine/ports.ts';
import { GOOGLE_MODEL, GOOGLE_SMALL_MODEL, googleTargetFor } from '../lib/google/catalog.ts';
import type { GoogleThread } from '../lib/google/turns.ts';
import { engineRoutes } from '../routes/engine.ts';
import { type VoiceFeature, built } from './types.ts';

/** THE SPEECH ENGINE: its install state and files, and the one engine every stream and dictation reads. */
export default {
  id: 'engine',
  register: f => {
    const { kernel } = f;
    const host = built(f.late.host, 'voice host');
    const engineLog = kernel.log.child('engine');
    const http = { request: async (url: string, init?: RequestInit) => await kernel.fetch.request(url, init) };
    const proofs = built(f.late.proofs, 'file proofs');
    const files = new StateEngineFiles(kernel.state, kernel.hostFacts, host.bulk, proofs);
    // The native engine's pause check: Silero on a speech thread of its own, so it never waits behind a Parakeet decode.
    const detector = new DetectorEngine({
      clock: kernel.clock,
      start: () => host.channel('speech', 'voice detector') as SpeechThread,
      log: {
        info: (message, fields) => engineLog.info(message, fields),
        warn: (message, fields) => engineLog.warn(message, fields),
      },
    });
    const engine = new SpeechEngine({
      http,
      files,
      detector,
      clock: kernel.clock,
      machine: () => kernel.identity.daemonName,
      native: built(f.late.native, 'native parts'),
      // Google's engine, tried first: its library (from the official mediapipe wheel) runs in a child of its own.
      google: {
        target: googleTargetFor(kernel.hostFacts.platform, process.arch),
        model: GOOGLE_MODEL,
        small: { model: GOOGLE_SMALL_MODEL },
        platform: `${kernel.hostFacts.platform}-${process.arch}`,
      },
      // Which Google model runs is the person's pick in voice.yaml (`machineEngine`), read at each use; absent: nothing was picked.
      choice: () => kernel.config.file(VOICE_CONFIG)?.machineEngine,
      startGoogle: () => host.channel('google', 'speech engine') as GoogleThread,
      // Every engine, native or WebAssembly, is a channel of the one host: a fault in a native library ends the host and not this daemon.
      start: () => host.channel('speech', 'speech engine') as SpeechThread,
      // The speaker model (speaker recognition, `45-speaker.feature.ts`) is fetched beside the engine once an Install has succeeded.
      afterInstall: () => {
        f.late.speaker?.prefetch();
      },
      // Its size is part of the native Install's, its notice goes out with the view, and Remove deletes it.
      companion: () => f.late.speaker,
      log: {
        info: (message, fields) => engineLog.info(message, fields),
        warn: (message, fields) => engineLog.warn(message, fields),
      },
    });
    kernel.lifecycle.onStop(() => void engine.unload('stopping'));
    f.late.engine = engine;
    return { routes: engineRoutes(engine), port: { engine } };
  },
} satisfies VoiceFeature;
