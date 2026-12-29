import { milliseconds } from '@ferretry/std';
import { MODELS_STATE } from '../../contract/index.ts';
import { FileProofs, identityOfEtag } from '../adapters/file-proofs.ts';
import { StateVerifiedMemo } from '../adapters/state-verified-memo.ts';
import { VoiceHost, voiceHostCommand } from '../adapters/voice-host-client.ts';
import { nativeTargetFor, nativeThreads, type NativeParts } from '../lib/native/catalog.ts';
import type { VoiceFeature } from './types.ts';

/**
 * THE VOICE HOST: ONE child process holds every engine (speech, voice detection, Google's, the reply voice) and the bulk
 * lane that hashes and writes model files: a fault or an out-of-memory kill ends it, never the daemon (docs/voice/host.md).
 * It starts at the first use. This feature serves nothing itself; the engines, the reply voice and the stream read it.
 */
export default {
  id: 'host',
  register: f => {
    const { kernel } = f;
    // The speech engine's native budget: four threads at most. Replies use their own measured CPU budget.
    const native: NativeParts = {
      target: nativeTargetFor(kernel.hostFacts.platform, process.arch),
      threads: () => nativeThreads(kernel.hostFacts.cpus, process.arch),
      platform: `${kernel.hostFacts.platform}-${process.arch}`,
    };
    const hostLog = kernel.log.child('host');
    const placement = f.daemon.uses.placement;
    let toldOpen: string | undefined;
    const host = new VoiceHost({
      spawn: kernel.spawn,
      clock: kernel.clock,
      command: voiceHostCommand(),
      log: hostLog,
      place: async () => {
        const place = await placement.current()?.voice();
        if (place === undefined) return undefined;
        if (!place.ok) throw new Error(place.error);
        if (place.value.kind === 'slice') return place.value.slice;
        // Said once for each reason: without a fence voice goes first when memory runs out, but it has no hard edge.
        if (place.value.because !== toldOpen) hostLog.info('voice.host.unfenced', { because: place.value.because });
        toldOpen = place.value.because;
        return undefined;
      },
    });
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
    f.late.native = native;
    f.late.host = host;
    f.late.proofs = proofs;
    return undefined;
  },
} satisfies VoiceFeature;
