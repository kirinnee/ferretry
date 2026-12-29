import { DEFAULT_VOICE_CONFIG, VOICE_CONFIG } from '../../contract/index.ts';
import { StateEngineFiles } from '../adapters/state-engine-files.ts';
import { StateReplyPace } from '../adapters/state-reply-pace.ts';
import { StateReplySpend } from '../adapters/state-reply-spend.ts';
import type { ReplyThread } from '../lib/engine/ports.ts';
import { REPLY_DIR, replyNativeThreads } from '../lib/reply/catalog.ts';
import { ElevenLabsReplyVoice } from '../lib/reply/elevenlabs.ts';
import { ReplyVoiceEngine } from '../lib/reply/engine.ts';
import { ReplyPace } from '../lib/reply/pace.ts';
import { routeReplyVoice } from '../lib/reply/router.ts';
import { replyVoiceRoutes } from '../routes/reply-voice.ts';
import { type VoiceFeature, built } from './types.ts';

/** THE REPLY VOICE: Kokoro, installed apart from speech with its own native child so listening never waits, and ElevenLabs, the optional one. */
export default {
  id: 'reply-voice',
  register: f => {
    const { kernel, vault } = f;
    const host = built(f.late.host, 'voice host');
    const native = built(f.late.native, 'native parts');
    // The reply voice (Kokoro): installed apart from speech, with its own native child so listening never waits.
    const stay = built(f.late.stay, 'stay rule');
    const replyLog = kernel.log.child('reply');
    const reply = new ReplyVoiceEngine({
      http: { request: async (url, init) => await kernel.fetch.request(url, init) },
      files: new StateEngineFiles(
        kernel.state,
        kernel.hostFacts,
        host.bulk,
        built(f.late.proofs, 'file proofs'),
        REPLY_DIR,
      ),
      clock: kernel.clock,
      idle: () => stay.idle(),
      machine: () => kernel.identity.daemonName,
      // Read at each line: a change in Settings is heard from the next sentence, and the file's absence or the key's is 1.0.
      speed: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).replyVoice.speed ?? 1,
      room: async (model, test) => await built(f.late.room, 'room keeper').take(model, false, test),
      native: { ...native, threads: () => replyNativeThreads(kernel.hostFacts.cpus, process.arch) },
      start: () => host.channel('reply', 'reply voice') as ReplyThread,
      // Too slow to speak is measured and remembered, so the next call is read by the device's own voice from its first word.
      pace: new ReplyPace(new StateReplyPace(kernel.state), () => kernel.clock.nowMs(), {
        info: (message, fields) => replyLog.info(message, fields),
      }),
      log: {
        info: (message, fields) => replyLog.info(message, fields),
        warn: (message, fields) => replyLog.warn(message, fields),
      },
    });
    kernel.lifecycle.onStop(() => void reply.unload('stopping'));
    stay.add(reply);

    // ElevenLabs, the optional reply voice: spent through the same outbound holder as the other keys, counted per character.
    const elevenlabsLog = kernel.log.child('elevenlabs');
    const elevenlabs = new ElevenLabsReplyVoice({
      authorizer: f.authorizer,
      secrets: { list: async () => await vault.names() },
      spend: new StateReplySpend(kernel.state),
      settings: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).replyVoice,
      today: () => new Intl.DateTimeFormat('en-CA').format(new Date(kernel.clock.nowMs())),
      monotonicMs: () => kernel.clock.nowMs(),
      log: { info: (message, fields) => elevenlabsLog.info(message, fields) },
    });
    // The voice a stream speaks in is chosen per use by voice.yaml, so a change in Settings is heard from the next line.
    f.late.replyVoice = routeReplyVoice({
      provider: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).replyVoice.provider,
      kokoro: reply,
      elevenlabs,
    });
    return { routes: replyVoiceRoutes(reply, elevenlabs, () => built(f.late.room, 'room keeper').pressed()) };
  },
} satisfies VoiceFeature;
