import { describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import {
  DOWNLINK_UNIT_BYTES,
  REPLY_DOWNLINK_UNIT_BYTES,
  UPLINK_UNIT_BYTES,
  type StreamSnapshot,
  encodeDownlinkUnit,
  encodeReplyDownlinkUnit,
} from '../../../contract/index.ts';
import { type MicSource, openVoiceStream, type ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';

const NONCE = 'cccccccccccccccc';

function rig(reply: boolean) {
  let listeners!: PluginSocketListeners;
  let onUnit: ((pcm: Int16Array) => void) | undefined;
  const socket: PluginSocket = { send: () => undefined, close: () => undefined };
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async unit => {
      onUnit = unit;
    },
    stop: () => undefined,
  };
  const player: ReplyPlayer = {
    position: () => undefined,
    play: () => undefined,
    stop: () => undefined,
    remainingMs: () => 0,
    close: () => undefined,
  };
  const handle = openVoiceStream(
    client,
    reply ? { t: 'start', v: 1, purpose: 'test', reply: 'machine' } : { t: 'start', v: 1, purpose: 'test' },
    mic,
    { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
    { player },
  );
  const down = (patch: Partial<StreamSnapshot>, pcm = new Int16Array(0)): Uint8Array => {
    const snapshot: StreamSnapshot = { v: 1, state: 'listening', nonce: NONCE, turn: 0, ...patch };
    return reply ? encodeReplyDownlinkUnit(snapshot, pcm) : encodeDownlinkUnit(snapshot);
  };
  return {
    handle,
    open: () => listeners.onOpen?.(),
    frame: (bytes: Uint8Array) => listeners.onFrame?.(bytes),
    mic: (pcm = new Int16Array(640)) => onUnit?.(pcm),
    down,
  };
}

describe('the stream seams', () => {
  test('onSnapshot hears every snapshot, in order, and stops when it is removed', () => {
    const r = rig(false);
    const heard: number[] = [];
    const off = r.handle.onSnapshot(snapshot => heard.push(snapshot.turn));
    r.open();
    r.frame(r.down({ turn: 1 }));
    r.frame(r.down({ turn: 2 }));
    off();
    r.frame(r.down({ turn: 3 }));
    expect(heard).toEqual([1, 2]);
  });

  test('onTurnState is called when the turn or its state changes, never for a repeat', () => {
    const r = rig(false);
    const seen: [number, string][] = [];
    r.handle.onTurnState((turn, state) => seen.push([turn, state]));
    r.open();
    r.frame(r.down({ state: 'listening', turn: 0 }));
    r.frame(r.down({ state: 'listening', turn: 0 }));
    r.frame(r.down({ state: 'hearing', turn: 1 }));
    r.frame(r.down({ state: 'working', turn: 1 }));
    r.frame(r.down({ state: 'working', turn: 1 }));
    r.frame(r.down({ state: 'listening', turn: 2 }));
    expect(seen).toEqual([
      [0, 'listening'],
      [1, 'hearing'],
      [1, 'working'],
      [2, 'listening'],
    ]);
  });

  test('onFirstLine is called once per line, at its first sound', () => {
    const r = rig(true);
    const lines: number[] = [];
    r.handle.onFirstLine(id => lines.push(id));
    r.open();
    const sound = new Int16Array(100).fill(5);
    r.frame(r.down({ audio: { id: 0, samples: 100, last: false } }, sound));
    r.frame(r.down({ audio: { id: 0, samples: 100, last: true } }, sound));
    r.frame(r.down({ audio: { id: 1, samples: 0, last: true, failed: 'reply_voice_failed' } }));
    r.frame(r.down({ audio: { id: 2, samples: 100, last: true } }, sound));
    expect(lines).toEqual([0, 2]);
  });

  test('a listener that throws neither ends the stream nor starves the next listener', () => {
    const r = rig(false);
    const heard: number[] = [];
    r.handle.onSnapshot(() => {
      throw new Error('a bad listener');
    });
    r.handle.onSnapshot(snapshot => heard.push(snapshot.turn));
    r.open();
    r.frame(r.down({ turn: 4 }));
    r.frame(r.down({ turn: 5 }));
    expect(heard).toEqual([4, 5]);
  });

  test('bytesSent counts what went to the socket and bytesReceived what came from it', () => {
    const r = rig(false);
    const start = new TextEncoder().encode(JSON.stringify({ t: 'start', v: 1, purpose: 'test' })).byteLength;
    expect(r.handle.bytesSent()).toBe(0);
    expect(r.handle.bytesReceived()).toBe(0);
    r.open();
    expect(r.handle.bytesSent()).toBe(start);
    r.mic();
    r.mic();
    expect(r.handle.bytesSent()).toBe(start + 2 * UPLINK_UNIT_BYTES);
    r.frame(r.down({}));
    r.frame(r.down({}));
    expect(r.handle.bytesReceived()).toBe(2 * DOWNLINK_UNIT_BYTES);
  });

  test('a stream that asked for the reply voice counts its larger unit', () => {
    const r = rig(true);
    r.open();
    r.frame(r.down({}));
    expect(r.handle.bytesReceived()).toBe(REPLY_DOWNLINK_UNIT_BYTES);
  });
});
