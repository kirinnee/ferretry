import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import streamFeature from '../../../daemon/features/60-stream.feature.ts';
import type { VoiceContext } from '../../../daemon/features/types.ts';
import type { OpusCall } from '../../../daemon/lib/host/opus-protocol.ts';
import { RoomKeeper } from '../../../daemon/lib/room/room-keeper.ts';
import { uplink } from '../../support/daemon/stream-codec.ts';
import { turnsOver } from '../../support/daemon/turns.ts';
import { waitingSocket } from '../../support/daemon/waiting-socket.ts';
import { nextTurn } from '../../support/turns.ts';

const settle = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) await nextTurn();
};

/**
 * The stream feature as `build()` registers it, over a REAL room keeper. Stand-ins are only what lies around the two: a speech engine that is
 * installed, and a voice host that writes down each channel it is asked for.
 */
function registered() {
  const clock = fixedClock();
  const did: string[] = [];
  const late: VoiceContext['late'] = {};
  const room = new RoomKeeper({
    room: async () => ({ bytes: 8e9, cores: 4, hard: true }),
    hostPid: () => undefined,
    programs: () => new Set(),
    settled: async () => ({ downloading: false }),
    end: () => undefined,
    streams: () => late.stream?.registry.streams ?? 0,
    clock,
    log: { info: message => void did.push(message) },
  });
  Object.assign(late, {
    room,
    host: {
      channel: (program: string, name: string) => {
        did.push(`channel ${program}, ${name}`);
        return {
          call: async (call: OpusCall) => {
            did.push(call.kind);
            return call.kind === 'opus.decode'
              ? { kind: call.kind, samples: new Uint8Array(call.lengths.length * 1280) }
              : { kind: call.kind };
          },
          terminate: async () => void did.push('channel closed'),
        };
      },
    },
    stay: { open: () => () => undefined },
    engine: {
      view: async () => ({ state: 'ready', machine: 'the-box' }),
      openTurn: turnsOver(async () => ({ text: '', decodeMs: 0, realTimeFactor: 0 })),
      detectSpeech: async () => [],
      spotter: async () => undefined,
    },
    replyVoice: { view: async () => ({ state: 'absent' }) },
  });
  const served = streamFeature.register({
    daemon: { uses: { conversation: { current: () => undefined } } },
    kernel: {
      clock,
      log: { child: () => ({ info: () => undefined }) },
      config: { file: () => undefined },
      hostFacts: { cpus: 4 },
    },
    gate: { policy: () => undefined, audit: async () => undefined },
    ferrets: {},
    late,
  } as unknown as VoiceContext);
  const accept = served?.sockets?.['GET /v1/voice/stream'];
  if (accept === undefined) throw new Error('the feature serves no stream');
  return { accept, room, did };
}

describe('the stream feature hands the room keeper to the sound codec', () => {
  test('the first sound of a stream asks the voice host for its codec only once hearing has its answer', async () => {
    const { accept, room, did } = registered();
    const open = await accept({ request: {}, params: new Map() } as never);
    const stream = await open(
      waitingSocket(
        () => undefined,
        () => undefined,
      ),
    );
    await stream.open?.();
    stream.fromClient(JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'dictate' }));
    stream.fromClient(uplink('clean', { loud: true }));
    await settle();
    // The sound is there and hearing has not been answered: a channel opened now would keep a voice host that has to leave.
    expect(did).toEqual([]);

    const loaded = await room.take('google');
    await settle();
    expect(did).toEqual(['channel opus, sound codec', 'opus.open', 'opus.decode']);
    loaded();
    stream.close();
    room.stop();
  });
});
