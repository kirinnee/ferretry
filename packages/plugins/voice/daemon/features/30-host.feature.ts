import { milliseconds } from '@ferretry/std';
import { MODELS_STATE } from '../../contract/index.ts';
import { FileProofs, identityOfEtag } from '../adapters/file-proofs.ts';
import { StateVerifiedMemo } from '../adapters/state-verified-memo.ts';
import { hostPlace } from '../adapters/host-place.ts';
import { VoiceHost, voiceHostCommand } from '../adapters/voice-host-client.ts';
import { nativeTargetFor, nativeThreads, type NativeParts } from '../lib/native/catalog.ts';
import { Stay } from '../lib/engine/stay.ts';
import { RAN_OUT, RoomKeeper } from '../lib/room/room-keeper.ts';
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
    const host = new VoiceHost({
      spawn: kernel.spawn,
      clock: kernel.clock,
      command: voiceHostCommand(),
      log: hostLog,
      place: hostPlace(() => placement.current(), hostLog),
      mayDownload: async () => await room.download(),
      ranOut: () => {
        room.endedForMemory();
        f.late.stream?.registry.makeRoom(RAN_OUT);
      },
    });
    const room = new RoomKeeper({
      room: async hostPid => await placement.current()?.voiceRoom(hostPid),
      hostPid: () => host.pid,
      programs: staying => host.programs(staying),
      settled: async () => await host.settled(),
      // The calls are told first, each in its own stream; then the host and every model in it end.
      end: (sentence, forFerrets) => {
        f.late.stream?.registry.makeRoom(sentence);
        host.letGo(forFerrets).catch(() => undefined);
      },
      streams: () => f.late.stream?.registry.streams ?? 0,
      giveWay: async () => (await f.late.stay?.giveWay()) === true,
      clock: kernel.clock,
      log: hostLog,
    });
    kernel.lifecycle.onStop(() => room.stop());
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
    f.late.room = room;
    f.late.proofs = proofs;
    f.late.stay = new Stay();
    return undefined;
  },
} satisfies VoiceFeature;
