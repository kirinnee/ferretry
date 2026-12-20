import { describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { decodeInterruptedFrame } from '../../../contract/index.ts';
import { type MicSource, openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';

/** The page tells the machine it interrupted the ferret's work for turn N: one fixed-size text frame, sent only while the stream is open. */
function rig() {
  let listeners!: PluginSocketListeners;
  const texts: string[] = [];
  const socket: PluginSocket = {
    send: frame => void (typeof frame === 'string' && texts.push(frame)),
    close: () => undefined,
  };
  const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
  const handle = openVoiceStream(
    {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return socket;
      },
    },
    { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'fer-1', speaker: 'on' },
    mic,
    { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
  );
  return { handle, texts, open: () => listeners.onOpen?.() };
}

describe('interruptedTurn', () => {
  test('sends the interrupted frame naming the turn once the stream is open', () => {
    const r = rig();
    r.open();
    r.handle.interruptedTurn(6);
    const frames = r.texts.map(text => decodeInterruptedFrame(text)).filter(frame => frame !== undefined);
    expect(frames).toEqual([{ t: 'interrupted', turn: 6 }]);
  });

  test('sends nothing before the stream is open', () => {
    const r = rig();
    r.handle.interruptedTurn(6);
    expect(r.texts.filter(text => decodeInterruptedFrame(text) !== undefined)).toEqual([]);
  });
});
