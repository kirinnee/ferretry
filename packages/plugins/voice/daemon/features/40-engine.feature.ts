import { DEFAULT_VOICE_CONFIG, VOICE_CONFIG } from '../../contract/index.ts';
import { StateEngineFiles } from '../adapters/state-engine-files.ts';
import { readTinyLibrary } from '../adapters/tiny-library.ts';
import { KWS_DIR } from '../lib/engine/catalog.ts';
import { DetectorEngine } from '../lib/engine/detector-engine.ts';
import { KeywordEngine } from '../lib/engine/keyword-engine.ts';
import { SpeechEngine } from '../lib/engine/engine.ts';
import { KEYWORD_LINES } from '../lib/stream/keyword-spotter.ts';
import type { KeywordThread, SpeechThread } from '../lib/engine/ports.ts';
import { GOOGLE_MODEL, GOOGLE_SMALL_MODEL, googleTargetFor } from '../lib/google/catalog.ts';
import type { GoogleThread } from '../lib/google/turns.ts';
import { tinyLibraryFile, tinyTargetFor, tinyThreads } from '../lib/tiny/catalog.ts';
import { engineRoutes } from '../routes/engine.ts';
import { type VoiceFeature, built } from './types.ts';

/** TinyASR for whoever never chose, in calls: this one line. Off, it is a choice like the others. */
const TINY_IS_DEFAULT = false;

/** THE SPEECH ENGINE: its install state and files, and the one engine every stream and dictation reads. */
export default {
  id: 'engine',
  register: f => {
    const { kernel } = f;
    const host = built(f.late.host, 'voice host');
    const engineLog = kernel.log.child('engine');
    const http = { request: async (url: string, init?: RequestInit) => await kernel.fetch.request(url, init) };
    const proofs = built(f.late.proofs, 'file proofs');
    const stay = built(f.late.stay, 'stay rule');
    const idle = () => stay.idle();
    const files = new StateEngineFiles(kernel.state, kernel.hostFacts, host.bulk, proofs);
    // The keyword spotter of a playing reply: a speech thread of its own in the voice host, its model in a folder of its own.
    const keywords = new KeywordEngine({
      http,
      idle,
      clock: kernel.clock,
      engineFiles: files,
      files: new StateEngineFiles(kernel.state, kernel.hostFacts, host.bulk, proofs, KWS_DIR),
      native: built(f.late.native, 'native parts'),
      start: () => host.channel('speech', 'keyword spotter') as KeywordThread,
      keywords: KEYWORD_LINES,
      enabled: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).keywordSpotter,
      log: {
        info: (message, fields) => engineLog.info(message, fields),
        warn: (message, fields) => engineLog.warn(message, fields),
      },
    });
    // The native engine's pause check: Silero on a speech thread of its own, so it never waits behind a Parakeet decode.
    const detector = new DetectorEngine({
      clock: kernel.clock,
      start: () => host.channel('speech', 'voice detector') as SpeechThread,
      log: {
        info: (message, fields) => engineLog.info(message, fields),
        warn: (message, fields) => engineLog.warn(message, fields),
      },
    });
    const native = built(f.late.native, 'native parts');
    const tiny = tinyTargetFor(kernel.hostFacts.platform, process.arch);
    const engine = new SpeechEngine({
      http,
      idle,
      files,
      keywords,
      detector,
      room: async (model, fast, test) => await built(f.late.room, 'room keeper').take(model, fast, test),
      clock: kernel.clock,
      machine: () => kernel.identity.daemonName,
      native,
      // The light one: our own library, carried in this program, its models from the maker.
      tiny: {
        library: tiny === undefined ? undefined : tinyLibraryFile(tiny),
        read: readTinyLibrary,
        byDefault: TINY_IS_DEFAULT,
        threads: () => tinyThreads(native.threads()),
      },
      // Google's engine, tried first: its library (from the official mediapipe wheel) runs in a child of its own.
      google: {
        target: googleTargetFor(kernel.hostFacts.platform, process.arch),
        model: GOOGLE_MODEL,
        small: { model: GOOGLE_SMALL_MODEL },
        platform: `${kernel.hostFacts.platform}-${process.arch}`,
      },
      // Which engine runs is the person's pick in voice.yaml (`machineEngine`), read at each use; absent: nothing was picked.
      choice: () => kernel.config.file(VOICE_CONFIG)?.machineEngine,
      startGoogle: () => host.channel('google', 'speech engine') as GoogleThread,
      // Every engine, native or WebAssembly, is a channel of the one host: a fault in a native library ends the host and not this daemon.
      start: () => host.channel('speech', 'speech engine') as SpeechThread,
      // The speaker model (speaker recognition, `45-speaker.feature.ts`) is fetched beside the engine once an Install has succeeded.
      afterInstall: () => {
        f.late.speaker?.prefetch();
        keywords.prefetch();
      },
      // Its size is part of the native Install's, its notice goes out with the view, and Remove deletes it.
      companion: () => f.late.speaker,
      log: {
        info: (message, fields) => engineLog.info(message, fields),
        warn: (message, fields) => engineLog.warn(message, fields),
      },
    });
    void keywords.report();
    kernel.lifecycle.onStop(() => void Promise.all([engine.unload('stopping'), keywords.unload('stopping')]));
    stay.add(engine, { hears: true });
    stay.add(keywords);
    f.late.engine = engine;
    return { routes: engineRoutes(engine, () => built(f.late.room, 'room keeper').pressed()), port: { engine } };
  },
} satisfies VoiceFeature;
