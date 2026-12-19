import { type DaemonHalf, implementDaemon } from '@ferretry/kernel/manifest';
import { composeFeatures } from '@ferretry/kernel/manifest';
import type { VoiceApi } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { voiceNativeSelftest } from './adapters/native-selftest.ts';
import { OutboundProviderAuthorizer } from './adapters/outbound-provider-authorizer.ts';
import {
  BULK_WORKER_URL,
  GOOGLE_WORKER_URL,
  OPUS_WORKER_URL,
  REPLY_WORKER_URL,
  SPEAKER_WORKER_URL,
  SPEECH_WORKER_URL,
  VOICE_HOST_URL,
} from './adapters/voice-host-client.ts';
import type { VoiceContext } from './features/types.ts';
import features from './generated/features.ts';

type Half = DaemonHalf<typeof manifest>;

/**
 * Voice (§2.3), daemon half: the dictation enhancer (`POST /v1/stt/enhance`), the speed-up keys' status and Test, the speech
 * engine and the reply voice, and the voice stream.
 *
 * Each feature lives in its own file under `./features/` (`NN-<feature>.feature.ts`, listed by the generator into
 * `./generated/features.ts`) and adds its own routes, sockets and members of the `voice` port; this file composes them and
 * keeps what is shared by all: the Vault's outbound holder and the clock reading. It holds no credential: a provider key is
 * spent only through that holder, named by secret and allowed hosts.
 */
export default implementDaemon(manifest, {
  // The voice host's program and the programs it runs on its threads: `fyd --check` starts and stops each, and a compiled binary embeds them.
  workers: {
    speech: SPEECH_WORKER_URL,
    reply: REPLY_WORKER_URL,
    google: GOOGLE_WORKER_URL,
    opus: OPUS_WORKER_URL,
    speaker: SPEAKER_WORKER_URL,
    bulk: BULK_WORKER_URL,
    'voice-host': VOICE_HOST_URL,
  },
  selftest: { voice: voiceNativeSelftest() },
  build(ctx) {
    const { kernel } = ctx;
    const f: VoiceContext = {
      daemon: ctx,
      kernel,
      vault: ctx.needs.vault,
      gate: ctx.needs.gate,
      ferrets: ctx.needs.ferrets,
      authorizer: new OutboundProviderAuthorizer(ctx.needs.vault),
      stopwatch: { monotonicMs: () => kernel.clock.nowMs() },
      late: {},
    };
    const served = composeFeatures<VoiceContext, VoiceApi>('voice', features, f);
    return {
      routes: served.routes as Half['routes'],
      sockets: served.sockets as Half['sockets'],
      // Every member of the port is some feature's.
      provides: { voice: served.port as VoiceApi },
    };
  },
});
