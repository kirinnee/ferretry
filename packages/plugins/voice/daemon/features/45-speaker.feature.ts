import { StateEngineFiles } from '../adapters/state-engine-files.ts';
import type { SpeakerEmbedder } from '../../contract/speaker.ts';
import { SPEAKER_DIR } from '../lib/speaker/catalog.ts';
import { SpeakerEmbedding } from '../lib/speaker/embedder.ts';
import type { SpeakerThread } from '../lib/speaker/protocol.ts';
import { type VoiceFeature, built } from './types.ts';

/**
 * THE SPEAKER EMBEDDER: a voiceprint of a stretch of speech, made by TitaNet-small on the native speech library in a worker thread
 * of the voice host that is its own (so it runs beside Parakeet, not behind it). It serves no route: voice streams read it
 * (`f.late.speaker`, handed to the stream feature as `StreamParts.speaker`), and the speech engine's Install tells it to fetch its
 * model.
 */
export default {
  id: 'speaker',
  register: f => {
    const { kernel } = f;
    const host = built(f.late.host, 'voice host');
    const proofs = built(f.late.proofs, 'file proofs');
    const stay = built(f.late.stay, 'stay rule');
    const log = kernel.log.child('speaker');
    const speaker = new SpeakerEmbedding({
      http: { request: async (url, init) => await kernel.fetch.request(url, init) },
      clock: kernel.clock,
      idle: () => stay.idle(),
      // The native library is the speech engine's own files; the voiceprint model has a folder of its own.
      engineFiles: new StateEngineFiles(kernel.state, kernel.hostFacts, host.bulk, proofs),
      files: new StateEngineFiles(kernel.state, kernel.hostFacts, host.bulk, proofs, SPEAKER_DIR),
      native: built(f.late.native, 'native parts'),
      start: () => host.channel('speaker', 'speaker recognition') as SpeakerThread,
      room: async () => await built(f.late.room, 'room keeper').take('speaker'),
      log: {
        info: (message, fields) => log.info(message, fields),
        warn: (message, fields) => log.warn(message, fields),
      },
    });
    kernel.lifecycle.onStop(() => void speaker.unload('stopping'));
    stay.add(speaker);
    f.late.speaker = speaker satisfies SpeakerEmbedder;
    return undefined;
  },
} satisfies VoiceFeature;
