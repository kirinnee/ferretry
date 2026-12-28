import { describe, expect, test } from 'bun:test';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { REPLY_AUDIO_SAMPLES, UNIT_SAMPLES, decodeLineFrame, framesFor } from '../../../contract/index.ts';
import type { MicSource } from '../../../app/lib/stream/mic-types.ts';
import type { PacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { createReplyPlayer, type PlayerContext } from '../../../app/lib/stream/reply-player.ts';
import { openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';
import { downUnit } from '../../support/app/stream-wire.ts';
import { nextTurn } from '../../support/turns.ts';

/** The page with two seconds of the reply in store: the real stream client and the real player, on a clock the row sets. */
const rig = () => {
  const clock = { now: 10 };
  const started: { at: number; seconds: number }[] = [];
  const stopped: number[] = [];
  const context: PlayerContext = {
    get currentTime() {
      return clock.now;
    },
    state: 'running',
    destination: {},
    resume: async () => undefined,
    close: async () => undefined,
    createBuffer: (_channels, length, rate) =>
      ({ duration: length / rate, copyToChannel: () => undefined }) as unknown as ReturnType<
        PlayerContext['createBuffer']
      >,
    createBufferSource: () => {
      const source = {
        buffer: undefined as unknown,
        connect: () => undefined,
        onended: null as (() => void) | null,
        start: (at: number) => void started.push({ at, seconds: (source.buffer as { duration: number }).duration }),
        stop: () => void stopped.push(clock.now),
      };
      return source;
    },
  };
  const decoder: PacketDecoder = {
    engine: 'wasm',
    decode: async () => new Float32Array(UNIT_SAMPLES),
    close: () => undefined,
  };
  const player = createReplyPlayer(context, async () => decoder);
  const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
  const sent: string[] = [];
  let listeners!: PluginSocketListeners;
  const handle = openVoiceStream(
    {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return { send: frame => void (typeof frame === 'string' && sent.push(frame)), close: () => undefined };
      },
    },
    { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
    mic,
    { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
    { player },
  );
  listeners.onOpen?.();
  return {
    clock,
    started,
    stopped,
    player,
    handle,
    sent,
    /** Units of 200 ms of line `id` arrive now, all at once. */
    arrive: async (id: number, units: number) => {
      for (let unit = 0; unit < units; unit += 1)
        listeners.onFrame?.(
          downUnit(
            { nonce: 'bbbbbbbbbbbbbbbb', audio: { id, samples: REPLY_AUDIO_SAMPLES, last: false } },
            Array.from({ length: framesFor(REPLY_AUDIO_SAMPLES) }, () => new Uint8Array(160).fill(5)),
          ),
        );
      for (let round = 0; round < 40; round += 1) await nextTurn();
    },
  };
};

describe('two seconds of the reply in store', () => {
  test('a connection that stops for a second and a half is not heard: the sound goes on without a gap', async () => {
    const r = rig();
    r.handle.speak('A long line.');
    await r.arrive(0, 10);
    r.clock.now += 1.5;
    await r.arrive(0, 8);
    expect(r.started).toHaveLength(18);
    for (const [index, piece] of r.started.slice(1).entries()) {
      const before = r.started[index] as (typeof r.started)[number];
      expect(piece.at - (before.at + before.seconds)).toBeCloseTo(0, 6);
    }
  });

  test('Stop while the connection is silent: the page is quiet in that call, says where the ears were, and never plays what comes late', async () => {
    const r = rig();
    r.handle.speak('A long line.');
    await r.arrive(0, 10);
    r.clock.now += 0.65;
    r.handle.interrupt();
    expect(r.stopped).toHaveLength(10);
    expect(new Set(r.stopped)).toEqual(new Set([r.clock.now]));
    expect(r.player.remainingMs()).toBe(0);
    // 0.65 s after the first sound came, less the 0.15 s it waits before it sounds.
    expect(decodeLineFrame(r.sent.at(-1) as string)).toMatchObject({ t: 'hush', cut: { id: 0, samples: 8_000 } });
    r.clock.now += 1;
    await r.arrive(0, 6);
    expect(r.started).toHaveLength(10);
    // The next line is a new reply and is heard.
    r.handle.speak('Another.');
    await r.arrive(1, 1);
    expect(r.started).toHaveLength(11);
  });
});
