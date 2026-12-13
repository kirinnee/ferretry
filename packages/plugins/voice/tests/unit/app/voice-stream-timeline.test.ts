import { describe, expect, test } from 'bun:test';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { CLASS_UNIT_SIZES, StreamProtocolError, decodeUplinkUnit, encodeUplinkUnit } from '../../../contract/index.ts';
import { micUnit, sentUnit } from '../../support/app/stream-wire.ts';
import { type MicUnit, type ReplyPlayer, openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';

/**
 * The audio timeline (review 3361): the page declares it in its start record, and marks every uplink unit captured while its
 * reply was HEARD, so the machine decides "said over the reply" on the phone's own clock, whatever the uplink's delay.
 */
describe('the browser end of the audio timeline', () => {
  function rig() {
    const sent: (string | Uint8Array)[] = [];
    let listeners!: PluginSocketListeners;
    let micOn: ((unit: MicUnit) => void) | undefined;
    let remaining = 0;
    let paused = false;
    const player: ReplyPlayer & { paused(): boolean } = {
      play: () => undefined,
      position: () => undefined,
      stop: () => undefined,
      remainingMs: () => remaining,
      close: () => undefined,
      paused: () => paused,
    };
    openVoiceStream(
      {
        socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
          listeners = given;
          return { send: frame => void sent.push(frame), close: () => undefined };
        },
      },
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'chat', ferretId: 'fer-1', reply: 'machine' },
      {
        start: async onUnit => {
          micOn = onUnit;
        },
        setMuted: () => undefined,
        stop: () => undefined,
      },
      { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
      { player },
    );
    return {
      sent,
      open: async () => {
        listeners.onOpen?.();
        await Promise.resolve();
      },
      unit: () => micOn?.(micUnit(1)),
      sound: (ms: number) => {
        remaining = ms;
      },
      pause: (on: boolean) => {
        paused = on;
      },
    };
  }

  test('the start record declares the timeline', async () => {
    const r = rig();
    await r.open();
    expect(JSON.parse(r.sent[0] as string)).toMatchObject({ purpose: 'chat', reply: 'machine', timeline: 1 });
  });

  test('a unit is marked heard exactly while the reply is in the player, a pause included', async () => {
    const r = rig();
    await r.open();
    r.unit();
    r.sound(400);
    r.unit();
    r.sound(0);
    r.pause(true);
    r.unit();
    r.pause(false);
    r.unit();
    expect(r.sent.slice(1).map(frame => sentUnit(frame).heard === true)).toEqual([false, true, true, false]);
  });
});

describe('the uplink heard mark on the wire', () => {
  test('it round-trips, and is left out of a unit that does not carry it', () => {
    const packet = Uint8Array.of(1, 2, 3);
    expect(
      decodeUplinkUnit('clean', encodeUplinkUnit('clean', { packet, control: 'none', echo: undefined, heard: true })),
    ).toEqual({
      packet,
      control: 'none',
      echo: undefined,
      heard: true,
    });
    const plain = decodeUplinkUnit('a', encodeUplinkUnit('a', { packet, control: 'muted', echo: undefined }));
    expect('heard' in plain).toBe(false);
  });

  test('a mark that is neither 0 nor 1 is a protocol error', () => {
    const bytes = encodeUplinkUnit('clean', { packet: Uint8Array.of(1), control: 'none', echo: undefined });
    bytes[CLASS_UNIT_SIZES.clean.upOpusBytes + 11] = 2;
    expect(() => decodeUplinkUnit('clean', bytes)).toThrow(StreamProtocolError);
  });
});
