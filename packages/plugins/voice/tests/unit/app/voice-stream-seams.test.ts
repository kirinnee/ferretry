import { describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { type StreamSnapshot, uplinkUnitBytesOf } from '../../../contract/index.ts';
import {
  type MicSource,
  type MicUnit,
  openVoiceStream,
  type ReplyPlayer,
} from '../../../app/lib/stream/voice-stream.ts';
import { DOWN_UNIT, downUnit, micUnit } from '../../support/app/stream-wire.ts';

const NONCE = 'cccccccccccccccc';

function rig(reply: boolean) {
  let listeners!: PluginSocketListeners;
  let onUnit: ((unit: MicUnit) => void) | undefined;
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
    setMuted: () => undefined,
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
    reply
      ? { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' }
      : { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' },
    mic,
    { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
    { player },
  );
  const down = (patch: Partial<StreamSnapshot>, packets: readonly Uint8Array[] = []): Uint8Array =>
    downUnit({ nonce: NONCE, ...patch }, packets);
  return {
    handle,
    open: () => listeners.onOpen?.(),
    frame: (bytes: Uint8Array) => listeners.onFrame?.(bytes),
    mic: () => onUnit?.(micUnit(0)),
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
    const sound = [new Uint8Array(160).fill(5)];
    r.frame(r.down({ audio: { id: 0, samples: 100, last: false } }, sound));
    r.frame(r.down({ audio: { id: 0, samples: 100, last: true } }, sound));
    r.frame(r.down({ audio: { id: 1, samples: 0, last: true, failed: 'reply_voice_failed' } }));
    r.frame(r.down({ audio: { id: 2, samples: 100, last: true } }, sound));
    expect(lines).toEqual([0, 2]);
  });

  test('onLineSent is called for each piece `speak` hands over, before any sound, whether sent or held', () => {
    const r = rig(true);
    const sent: number[] = [];
    r.handle.onLineSent(id => sent.push(id));
    // Held: the stream has not opened yet.
    expect(r.handle.speak('First.').map(line => line.id)).toEqual([0]);
    expect(sent).toEqual([0]);
    r.open();
    expect(r.handle.speak('Second.').map(line => line.id)).toEqual([1]);
    expect(sent).toEqual([0, 1]);
  });

  test('a stream that asked for no reply voice hands over nothing', () => {
    const r = rig(false);
    const sent: number[] = [];
    r.handle.onLineSent(id => sent.push(id));
    r.open();
    expect(r.handle.speak('Hello.')).toEqual([]);
    expect(sent).toEqual([]);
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
    const start = new TextEncoder().encode(
      JSON.stringify({ t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', timeline: 1, behind: 1 }),
    ).byteLength;
    expect(r.handle.bytesSent()).toBe(0);
    expect(r.handle.bytesReceived()).toBe(0);
    r.open();
    expect(r.handle.bytesSent()).toBe(start);
    r.mic();
    r.mic();
    expect(r.handle.bytesSent()).toBe(start + 2 * uplinkUnitBytesOf('clean'));
    r.frame(r.down({}));
    r.frame(r.down({}));
    expect(r.handle.bytesReceived()).toBe(2 * DOWN_UNIT);
  });

  test('a stream that asked for the reply voice has the same unit size: the audio area is only empty or not', () => {
    const r = rig(true);
    r.open();
    r.frame(r.down({}));
    expect(r.handle.bytesReceived()).toBe(DOWN_UNIT);
  });
});
