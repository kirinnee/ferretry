import { DEFAULT_VOICE_CONFIG, VOICE_CONFIG } from '../../contract/index.ts';
import { codecOverThread, type CodecPort, type OpusThread } from '../lib/stream/opus.ts';
import { type VoiceStreamDeps, voiceStreamAccept } from '../lib/stream/accept.ts';
import { ContextFeed, recentMessages } from '../lib/stream/context-feed.ts';
import { ferretNow } from '../lib/stream/ferret-now.ts';
import { conversationSend } from '../lib/stream/conversation-send.ts';
import { StreamRegistry } from '../lib/stream/registry.ts';
import { warmRoutes } from '../lib/stream/warm.ts';
import { type VoiceFeature, built } from './types.ts';

/**
 * THE VOICE STREAM: the microphone up, the words down. Each finished turn is sent to the ferret through Conversation's
 * send, as the person's own message. It owns the registry of live streams and how a turn reaches a ferret, which the
 * kept words and the entry route (the next features) read.
 */
export default {
  id: 'stream',
  register: f => {
    const { kernel, gate, ferrets } = f;
    const host = built(f.late.host, 'voice host');
    const streamLog = kernel.log.child('stream');
    const registry = new StreamRegistry();
    const stay = built(f.late.stay, 'stay rule');
    const send: VoiceStreamDeps['send'] = () => {
      const conversation = f.daemon.uses.conversation.current();
      return conversation === undefined ? undefined : conversationSend(conversation);
    };
    const resolveFerret: VoiceStreamDeps['resolveFerret'] = async reference => {
      const address = await ferrets.resolve(reference);
      return address.kind === 'ferret' ? address.id : undefined;
    };
    // What a turn is repaired from: the ferret's last messages, read in the background, never in the turn (the person's switch is read at each ask).
    const contextFeed = new ContextFeed({
      read: async ferretId => await recentMessages(f.daemon.uses.conversation.current())(ferretId),
      clock: kernel.clock,
      enabled: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).contextTerms,
    });
    const fleetUseGranted = (): boolean => gate.policy()?.grants.fleet.use === true;
    const log: VoiceStreamDeps['log'] = { info: (message, fields) => streamLog.info(message, fields) };
    const pressed = (): void => built(f.late.room, 'room keeper').pressed(true);
    f.late.stream = { registry, send, resolveFerret, fleetUseGranted, log };
    // The sound codec of each stream (Opus, WebAssembly) is a channel of the voice host: a stream's sound is never decoded here.
    const codecs: CodecPort = {
      open: linkClass =>
        codecOverThread(
          () => host.channel('opus', 'sound codec') as OpusThread,
          linkClass,
          async () => await built(f.late.room, 'room keeper').hearingAnswered(),
        ),
    };
    return {
      routes: warmRoutes({
        engine: built(f.late.engine, 'speech engine'),
        reply: built(f.late.replyVoice, 'reply voice'),
        log,
        pressed,
        stay,
      }),
      sockets: {
        'GET /v1/voice/stream': voiceStreamAccept({
          engine: built(f.late.engine, 'speech engine'),
          codecs,
          reply: built(f.late.replyVoice, 'reply voice'),
          speaker: f.late.speaker,
          // Read at each stream: the person's switch in voice.yaml (default on) and the engine's spotter, when this machine has one.
          spotter: async () =>
            (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).keywordSpotter
              ? await built(f.late.engine, 'speech engine').spotter()
              : undefined,
          clock: kernel.clock,
          cpus: () => kernel.hostFacts.cpus,
          registry,
          pressed,
          opens: others => built(f.late.room, 'room keeper').opens(others),
          send,
          terms: ferretId => contextFeed.terms(ferretId),
          shortWords: {
            sendAll: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).sendShortWords,
            ferret: async ferretId =>
              await ferretNow(
                {
                  prompt: async id => await ferrets.prompt?.(id as Parameters<NonNullable<typeof ferrets.prompt>>[0]),
                  conversation: () => f.daemon.uses.conversation.current(),
                  clock: kernel.clock,
                },
                ferretId,
              ),
          },
          resolveFerret,
          fleetUseGranted,
          audit: async draft => await gate.audit(draft),
          log,
          stay,
        }),
      },
    };
  },
} satisfies VoiceFeature;
