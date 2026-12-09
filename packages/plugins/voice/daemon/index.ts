import { implementDaemon } from '@ferretry/kernel/manifest';
import { milliseconds } from '@ferretry/std';
import { DEFAULT_VOICE_CONFIG, MODELS_STATE, type VoiceApi, VOICE_CONFIG } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { voiceNativeSelftest } from './adapters/native-selftest.ts';
import { OutboundProviderAuthorizer } from './adapters/outbound-provider-authorizer.ts';
import { StateSpeedupTestLedger } from './adapters/state-speedup-test-ledger.ts';
import { JevProbe } from './lib/speedups/jev-probe.ts';
import { SpeedupsService } from './lib/speedups/service.ts';
import { type CleanupSettings, DEFAULT_CLEANUP_SETTINGS } from './lib/stt/enhancement.ts';
import { SttEnhancementService } from './lib/stt/enhancer.ts';
import { FileProofs, identityOfEtag } from './adapters/file-proofs.ts';
import { StateEngineFiles } from './adapters/state-engine-files.ts';
import { StateVerifiedMemo } from './adapters/state-verified-memo.ts';
import {
  BULK_WORKER_URL,
  GOOGLE_WORKER_URL,
  OPUS_WORKER_URL,
  REPLY_WORKER_URL,
  SPEECH_WORKER_URL,
  VOICE_HOST_URL,
  VoiceHost,
  voiceHostCommand,
} from './adapters/voice-host-client.ts';
import type { ReplyThread, SpeechThread } from './lib/engine/ports.ts';
import { GOOGLE_MODEL, GOOGLE_SMALL_MODEL, googleTargetFor } from './lib/google/catalog.ts';
import type { GoogleThread } from './lib/google/turns.ts';
import { nativeTargetFor, nativeThreads, type NativeParts } from './lib/native/catalog.ts';
import { REPLY_DIR, replyNativeThreads } from './lib/reply/catalog.ts';
import { ReplyVoiceEngine } from './lib/reply/engine.ts';
import { ElevenLabsReplyVoice } from './lib/reply/elevenlabs.ts';
import { routeReplyVoice } from './lib/reply/router.ts';
import { StateReplySpend } from './adapters/state-reply-spend.ts';
import { SpeechEngine } from './lib/engine/engine.ts';
import type { CallerGovernance } from '@ferretry/core-gate/contract';
import {
  auditActorOf,
  deviceKeyOf,
  mayUseFleet,
  sentRecorder,
  type VoiceStreamDeps,
  voiceStreamAccept,
} from './lib/stream/accept.ts';
import { enterVoiceChat } from './lib/stream/entry.ts';
import { keptRoutes } from './lib/stream/kept.ts';
import { codecOverThread, type CodecPort, type OpusThread } from './lib/stream/opus.ts';
import { StreamRegistry } from './lib/stream/registry.ts';
import { voiceRoutes } from './routes.ts';

/**
 * Voice (§2.3), daemon half: the dictation enhancer (`POST /v1/stt/enhance`) and the speed-up keys' status and Test.
 *
 * It holds no credential. The provider key is spent only through the Vault's outbound holder, named by secret and
 * allowed hosts (`OutboundProviderAuthorizer`); the cleanup settings are `voice.yaml`, read per call so an edit takes
 * effect at once; one log line per call carries sizes and reasons only, because the report type has no field a
 * transcript could ride in.
 */
export default implementDaemon(manifest, {
  // The voice host's program and the programs it runs on its threads: `fyd --check` starts and stops each, and a compiled binary embeds them.
  workers: {
    speech: SPEECH_WORKER_URL,
    reply: REPLY_WORKER_URL,
    google: GOOGLE_WORKER_URL,
    opus: OPUS_WORKER_URL,
    bulk: BULK_WORKER_URL,
    'voice-host': VOICE_HOST_URL,
  },
  selftest: { voice: voiceNativeSelftest() },
  build(ctx) {
    const { kernel } = ctx;
    const { vault, gate, ferrets } = ctx.needs;
    const authorizer = new OutboundProviderAuthorizer(vault);
    const stopwatch = { monotonicMs: () => kernel.clock.nowMs() };
    const log = kernel.log.child('stt');

    const cleanup = (): CleanupSettings => kernel.config.file(VOICE_CONFIG)?.postProcessing ?? DEFAULT_CLEANUP_SETTINGS;
    const enhancement = new SttEnhancementService(authorizer, stopwatch, {
      cleanup,
      report: report => log.info('stt.enhance', { ...report }),
    });
    const speedups = new SpeedupsService({
      authorizer,
      secrets: { list: async () => await vault.names() },
      ledger: new StateSpeedupTestLedger(kernel.state),
      clock: { monotonicMs: stopwatch.monotonicMs, now: () => kernel.clock.now() },
      guard: new JevProbe(authorizer),
    });

    // The speech engine's native budget: four threads at most. Replies below use their own measured CPU budget.
    const native: NativeParts = {
      target: nativeTargetFor(kernel.hostFacts.platform, process.arch),
      threads: () => nativeThreads(kernel.hostFacts.cpus),
      platform: `${kernel.hostFacts.platform}-${process.arch}`,
    };

    // ONE voice host holds every engine (speech, voice detection, Google's, the reply voice) and the bulk lane that hashes and writes
    // model files: a fault or an out-of-memory kill ends it, never the daemon (docs/voice/host.md). It starts at the first use.
    const hostLog = kernel.log.child('host');
    const host = new VoiceHost({ spawn: kernel.spawn, clock: kernel.clock, command: voiceHostCommand(), log: hostLog });
    kernel.lifecycle.onStop(() => void host.terminate());
    // What this machine has already proved is the pinned bytes (state/voice/verified.json), shared by every engine's files.
    const proofs = new FileProofs({
      bulk: host.bulk,
      store: new StateVerifiedMemo(kernel.state),
      // The state port's etag (inode, size, mtime, device, ctime), only while it is settled: the identity a row is keyed by.
      identity: async name => {
        const version = await kernel.state.version(MODELS_STATE, name);
        return version?.settled === true ? identityOfEtag(version.etag) : undefined;
      },
      nowMs: () => kernel.clock.nowMs(),
      sleep: async ms => await new Promise<void>(resolve => void kernel.clock.after(milliseconds(ms), resolve)),
    });

    const engineLog = kernel.log.child('engine');
    const engine = new SpeechEngine({
      http: { request: async (url, init) => await kernel.fetch.request(url, init) },
      files: new StateEngineFiles(kernel.state, kernel.hostFacts, host.bulk, proofs),
      clock: kernel.clock,
      machine: () => kernel.identity.daemonName,
      native,
      // Google's engine, tried first: its library (from the official mediapipe wheel) runs in a child of its own.
      google: {
        target: googleTargetFor(kernel.hostFacts.platform, process.arch),
        model: GOOGLE_MODEL,
        small: { model: GOOGLE_SMALL_MODEL },
        platform: `${kernel.hostFacts.platform}-${process.arch}`,
      },
      // Which Google model runs is the person's pick in voice.yaml (`machineEngine`), read at each use; absent is the larger one.
      choice: () => kernel.config.file(VOICE_CONFIG)?.machineEngine,
      startGoogle: () => host.channel('google', 'speech engine') as GoogleThread,
      // Every engine, native or WebAssembly, is a channel of the one host: a fault in a native library ends the host and not this daemon.
      start: () => host.channel('speech', 'speech engine') as SpeechThread,
      log: {
        info: (message, fields) => engineLog.info(message, fields),
        warn: (message, fields) => engineLog.warn(message, fields),
      },
    });
    kernel.lifecycle.onStop(() => void engine.unload());

    // The reply voice (Kokoro): installed apart from speech, with its own native child so listening never waits.
    const replyLog = kernel.log.child('reply');
    const reply = new ReplyVoiceEngine({
      http: { request: async (url, init) => await kernel.fetch.request(url, init) },
      files: new StateEngineFiles(kernel.state, kernel.hostFacts, host.bulk, proofs, REPLY_DIR),
      clock: kernel.clock,
      machine: () => kernel.identity.daemonName,
      native: { ...native, threads: () => replyNativeThreads(kernel.hostFacts.cpus) },
      start: () => host.channel('reply', 'reply voice') as ReplyThread,
      log: {
        info: (message, fields) => replyLog.info(message, fields),
        warn: (message, fields) => replyLog.warn(message, fields),
      },
    });
    kernel.lifecycle.onStop(() => void reply.unload());

    // ElevenLabs, the optional reply voice: spent through the same outbound holder as the other keys, counted per character.
    const elevenlabsLog = kernel.log.child('elevenlabs');
    const elevenlabs = new ElevenLabsReplyVoice({
      authorizer,
      secrets: { list: async () => await vault.names() },
      spend: new StateReplySpend(kernel.state),
      settings: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).replyVoice,
      today: () => new Intl.DateTimeFormat('en-CA').format(new Date(kernel.clock.nowMs())),
      monotonicMs: () => kernel.clock.nowMs(),
      log: { info: (message, fields) => elevenlabsLog.info(message, fields) },
    });
    // The voice a stream speaks in is chosen per use by voice.yaml, so a change in Settings is heard from the next line.
    const replyVoice = routeReplyVoice({
      provider: () => (kernel.config.file(VOICE_CONFIG) ?? DEFAULT_VOICE_CONFIG).replyVoice.provider,
      kokoro: reply,
      elevenlabs,
    });

    const voice: VoiceApi = {
      engine,
      enhance: async input => await enhancement.enhance(input),
      speedups: async () => await speedups.view(),
      testSpeedup: async provider => await speedups.test(provider),
      settings: () =>
        kernel.config.file(VOICE_CONFIG) ?? { ...DEFAULT_VOICE_CONFIG, postProcessing: DEFAULT_CLEANUP_SETTINGS },
    };

    // The voice stream: each finished turn is sent to the ferret through Conversation's send, as the person's own message.
    const streamLog = kernel.log.child('stream');
    const registry = new StreamRegistry();
    const send: VoiceStreamDeps['send'] = () => {
      const conversation = ctx.uses.conversation.current();
      if (conversation === undefined) return undefined;
      return async (ferretId, message, sendId) => {
        const sent = await conversation.send(
          ferretId as Parameters<typeof conversation.send>[0],
          { kind: 'owner' },
          { message, sendId },
        );
        return sent.ok ? { ok: true } : { ok: false, code: 'send_refused' };
      };
    };
    const resolveFerret: VoiceStreamDeps['resolveFerret'] = async reference => {
      const address = await ferrets.resolve(reference);
      return address.kind === 'ferret' ? address.id : undefined;
    };
    const fleetUseGranted = (): boolean => gate.policy()?.grants.fleet.use === true;
    // The sound codec of each stream (Opus, WebAssembly) is a channel of the voice host: a stream's sound is never decoded here.
    const codecs: CodecPort = {
      open: linkClass => codecOverThread(() => host.channel('opus', 'sound codec') as OpusThread, linkClass),
    };
    const sockets = {
      'GET /v1/voice/stream': voiceStreamAccept({
        engine,
        codecs,
        reply: replyVoice,
        clock: kernel.clock,
        registry,
        send,
        resolveFerret,
        fleetUseGranted,
        audit: async draft => await gate.audit(draft),
        log: { info: (message, fields) => streamLog.info(message, fields) },
      }),
    };

    return {
      routes: {
        ...keptRoutes({
          registry,
          clock: kernel.clock,
          send,
          resolveFerret,
          mayChat: call =>
            mayUseFleet((call as { readonly governance?: CallerGovernance }).governance, fleetUseGranted),
          deviceOf: call => deviceKeyOf(call as Parameters<typeof deviceKeyOf>[0]),
          recordSent: (call, ferretId) =>
            sentRecorder(
              { audit: async draft => await gate.audit(draft), log: { info: (m, f) => streamLog.info(m, f) } },
              auditActorOf(call as Parameters<typeof auditActorOf>[0]),
              'kept',
            )(ferretId),
          log: { info: (message, fields) => streamLog.info(message, fields) },
        }),
        ...voiceRoutes(enhancement, speedups, engine, reply, elevenlabs, (body, call) =>
          enterVoiceChat(
            {
              registry,
              clock: kernel.clock,
              send,
              resolveFerret,
              log: { info: (message, fields) => streamLog.info(message, fields) },
              mayChat: () =>
                mayUseFleet((call as { readonly governance?: CallerGovernance }).governance, fleetUseGranted),
            },
            body,
          ),
        ),
      },
      sockets,
      provides: { voice },
    };
  },
});
