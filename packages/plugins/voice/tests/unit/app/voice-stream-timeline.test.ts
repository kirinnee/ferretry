import { describe, expect, test } from 'bun:test';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { CLASS_UNIT_SIZES, StreamProtocolError, decodeUplinkUnit, encodeUplinkUnit } from '../../../contract/index.ts';
import { micUnit, sentUnit } from '../../support/app/stream-wire.ts';
import { type MicUnit, type ReplyPlayer, openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';

/**
 * The audio timeline (review 3361): the page declares it in its start record, and marks every uplink unit captured while its
 * reply was HEARD. The mark is what the microphone stamped at CAPTURE (review 3361 fix2, 2), never the player when it is sent.
 */
describe('the browser end of the audio timeline', () => {
  const START = {
    t: 'start',
    v: 2,
    codec: 'opus',
    class: 'clean',
    purpose: 'chat',
    ferretId: 'fer-1',
    reply: 'machine',
  } as const;

  function rig() {
    const sent: (string | Uint8Array)[] = [];
    let listeners!: PluginSocketListeners;
    let micOn: ((unit: MicUnit) => void) | undefined;
    let probe: (() => boolean) | undefined;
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
      START,
      {
        start: async onUnit => {
          micOn = onUnit;
        },
        markHeard: heardNow => {
          probe = heardNow;
        },
        setMuted: () => undefined,
        stop: () => undefined,
      },
      { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
      { player },
    );
    const units = () => sent.filter((frame): frame is Uint8Array => typeof frame !== 'string');
    return {
      sent,
      units,
      open: async () => {
        listeners.onOpen?.();
        await Promise.resolve();
      },
      /** One unit, stamped as the real microphone stamps it: by asking the probe the stream gave it, at capture. */
      capture: () => ({ ...micUnit(1), heard: probe?.() === true }),
      send: (unit: MicUnit) => micOn?.(unit),
      sound: (ms: number) => {
        remaining = ms;
      },
      pause: (on: boolean) => {
        paused = on;
      },
      marks: () => units().map(frame => sentUnit(frame).heard === true),
    };
  }

  test('the start record declares the timeline', async () => {
    const r = rig();
    await r.open();
    expect(JSON.parse(r.sent[0] as string)).toEqual({ ...START, timeline: 1, behind: 1 });
  });

  test('a unit is marked heard exactly while the reply is in the player at capture, a pause included', async () => {
    const r = rig();
    await r.open();
    r.send(r.capture());
    r.sound(400);
    r.send(r.capture());
    r.sound(0);
    r.pause(true);
    r.send(r.capture());
    r.pause(false);
    r.send(r.capture());
    expect(r.marks()).toEqual([false, true, true, false]);
  });

  test('the mark is the one stamped at CAPTURE: the player sounding when it is sent changes nothing, either way', async () => {
    const r = rig();
    await r.open();
    // Captured before the reply sounded, sent (after a slow encode) while it sounds: not heard.
    const before = r.capture();
    r.sound(400);
    const during = r.capture();
    r.send(before);
    // Captured while it sounded, sent after it finished: heard.
    r.sound(0);
    r.send(during);
    expect(r.marks()).toEqual([false, true]);
  });
});

describe('the pre-roll mark', () => {
  test('a unit the microphone released from its keep is marked on the wire, a live one is not', async () => {
    let micOn!: (unit: MicUnit) => void;
    const sent: (string | Uint8Array)[] = [];
    let listeners!: PluginSocketListeners;
    openVoiceStream(
      {
        socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
          listeners = given;
          return { send: frame => void sent.push(frame), close: () => undefined };
        },
      },
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test' },
      {
        start: async onUnit => {
          micOn = onUnit;
        },
        setMuted: () => undefined,
        stop: () => undefined,
      },
      { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
      {},
    );
    listeners.onOpen?.();
    await Promise.resolve();
    micOn({ ...micUnit(1), preRoll: true });
    micOn(micUnit(1));
    const units = sent.filter((frame): frame is Uint8Array => typeof frame !== 'string');
    expect(units.map(frame => sentUnit(frame).preRoll === true)).toEqual([true, false]);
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
