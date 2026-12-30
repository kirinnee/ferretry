import { describe, expect, test } from 'bun:test';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { REPLY_AUDIO_SAMPLES, UNIT_SAMPLES, decodeLineFrame, framesFor } from '../../../contract/index.ts';
import type { MicSource } from '../../../app/lib/stream/mic-types.ts';
import type { PacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { PlayTally } from '../../../app/lib/stream/play-counts.ts';
import { createReplyPlayer, type PlayerContext } from '../../../app/lib/stream/reply-player.ts';
import { openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';
import { downUnit } from '../../support/app/stream-wire.ts';
import { nextTurn } from '../../support/turns.ts';

describe('what the person heard of the holes (the tally)', () => {
  test('sound that follows on without a break is no hole, whatever the machine did', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true);
    tally.scheduled(0, 10.2, 0.2, true);
    tally.scheduled(0, 10.4, 0.2, true);
    expect(tally.counts()).toMatchObject({ gaps: 0, pauses: 0, unseen: 0 });
  });

  test('a piece that starts after the last ended is a hole inside the line; the sum and the longest are kept', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true); // ends 10.2
    tally.scheduled(0, 10.66, 0.2, true); // 460 ms of nothing
    tally.scheduled(0, 11.41, 0.2, true); // ends 10.86: 550 ms
    expect(tally.counts()).toMatchObject({ gaps: 2, gapMs: 1_010, longestGapMs: 550, pauses: 0 });
  });

  test('a line the page sent at once and heard 2 s late is a pause between lines, never a hole in one', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true); // ends 10.2
    tally.asked(1, 10.0); // sent while line 0 still played: the wait begins when it ended
    tally.scheduled(1, 12.2, 0.2, true); // 2 s after line 0 ended
    expect(tally.counts()).toMatchObject({ gaps: 0, pauses: 1, pauseMs: 2_000 });
  });

  test('a line sent early needs no lead: a hole of 140 ms between two lines is one pause of 140, and 400 ms counts 400', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true); // ends 10.2
    tally.asked(1, 9.0);
    tally.scheduled(1, 10.34, 0.2, true); // 140 ms after line 0 ended; ends 10.54
    tally.asked(2, 9.5);
    tally.scheduled(2, 10.94, 0.2, true); // 400 ms after line 1 ended
    expect(tally.counts()).toMatchObject({ gaps: 0, pauses: 2, pauseMs: 540 });
  });

  test('20 s of the person\u2019s own talk before the next line is sent is no pause: it begins when the line was sent', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true);
    tally.asked(1, 30); // the person talked for 20 s, then the next line was sent
    tally.scheduled(1, 30.15, 0.2, true); // heard at once (the player's own lead)
    expect(tally.counts()).toMatchObject({ gaps: 0, pauses: 0, pauseMs: 0 });
  });

  test('a line the page never said it sent is not counted as a pause: nothing says how long it waited', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true);
    tally.scheduled(1, 40, 0.2, true);
    expect(tally.counts().pauses).toBe(0);
  });

  test('a stop ends the reply: the sound after it opens a new reply and leaves no hole, the counts stay', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true);
    tally.scheduled(0, 10.5, 0.2, true);
    tally.stopped();
    tally.scheduled(1, 90, 0.2, true);
    expect(tally.counts()).toMatchObject({ gaps: 1, gapMs: 300, pauses: 0 });
  });

  test('a hole of 30 ms or less is not one', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, true);
    tally.scheduled(0, 10.23, 0.2, true);
    expect(tally.counts().gaps).toBe(0);
  });

  test('a piece scheduled while the output was not running is told as unseen, never as nothing', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, false);
    expect(tally.counts().unseen).toBe(1);
  });

  test('a piece that would not decode is told as unseen, never as nothing', () => {
    const tally = new PlayTally(0.15);
    tally.undecodable();
    expect(tally.counts().unseen).toBe(1);
  });

  test('a new stream starts over', () => {
    const tally = new PlayTally(0.15);
    tally.scheduled(0, 10, 0.2, false);
    tally.scheduled(0, 11, 0.2, true);
    tally.reset();
    expect(tally.counts()).toEqual({ gaps: 0, longestGapMs: 0, gapMs: 0, pauses: 0, pauseMs: 0, unseen: 0 });
  });
});

/** The real stream client and the real player, on a clock the row sets. */
const rig = (state: { value: string } = { value: 'running' }, decoding: 'works' | 'fails' = 'works') => {
  const clock = { now: 10 };
  const context: PlayerContext = {
    get currentTime() {
      return clock.now;
    },
    get state() {
      return state.value;
    },
    destination: {},
    resume: async () => undefined,
    close: async () => undefined,
    createBuffer: (_channels, length, rate) =>
      ({ duration: length / rate, copyToChannel: () => undefined }) as unknown as ReturnType<
        PlayerContext['createBuffer']
      >,
    createBufferSource: () => ({
      buffer: undefined as unknown,
      connect: () => undefined,
      onended: null as (() => void) | null,
      start: () => undefined,
      stop: () => undefined,
    }),
  };
  const decoder: PacketDecoder = {
    engine: 'wasm',
    decode: async () => {
      if (decoding === 'fails') throw new Error('this packet will not decode');
      return new Float32Array(UNIT_SAMPLES);
    },
    close: () => undefined,
  };
  const player = createReplyPlayer(context, async () => decoder);
  const mic: MicSource = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
  const sent: string[] = [];
  let gone = false;
  let listeners!: PluginSocketListeners;
  const handle = openVoiceStream(
    {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return {
          send: frame => {
            if (gone) throw new Error('the socket is gone');
            if (typeof frame === 'string') sent.push(frame);
          },
          close: () => undefined,
        };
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
    player,
    handle,
    sent,
    breakSend: () => {
      gone = true;
    },
    played: () => {
      const frames = sent.filter(text => text.startsWith('{"t":"played"')).map(text => decodeLineFrame(text));
      return frames.at(-1);
    },
    arrive: async (id: number, units: number, last = false) => {
      for (let unit = 0; unit < units; unit += 1)
        listeners.onFrame?.(
          downUnit(
            {
              nonce: 'bbbbbbbbbbbbbbbb',
              audio: { id, samples: REPLY_AUDIO_SAMPLES, last: last && unit === units - 1 },
            },
            Array.from({ length: framesFor(REPLY_AUDIO_SAMPLES) }, () => new Uint8Array(160).fill(5)),
          ),
        );
      for (let round = 0; round < 40; round += 1) await nextTurn();
    },
  };
};

describe('the page tells the machine what the person heard', () => {
  test('a socket that is already gone says nothing and Stop still ends the call', async () => {
    const r = rig();
    r.handle.speak('A line.');
    await r.arrive(0, 5, true);
    r.breakSend();
    expect(() => r.handle.stop()).not.toThrow();
    expect(r.played()).toBeUndefined();
  });

  test('sound sent early and played whole is no hole, and the page says 0 holes at the end of the call', async () => {
    const r = rig();
    r.handle.speak('A line.');
    await r.arrive(0, 5);
    r.clock.now += 0.5;
    await r.arrive(0, 5, true);
    r.handle.stop();
    expect(r.played()).toEqual({ t: 'played', gaps: 0, longestGapMs: 0, gapMs: 0, pauses: 0, pauseMs: 0, unseen: 0 });
  });

  test('a unit that comes after the sound ran out is a hole the person heard, and the frame carries its length', async () => {
    const r = rig();
    r.handle.speak('A line.');
    await r.arrive(0, 2); // 400 ms of sound, from 10.15
    r.clock.now += 2; // it ran out at 10.55; the next unit arrives at 12, is scheduled at 12.15
    await r.arrive(0, 1, true);
    r.handle.stop();
    const frame = r.played();
    expect(frame).toMatchObject({ t: 'played', gaps: 1, pauses: 0, unseen: 0 });
    expect(frame && 'gapMs' in frame ? frame.gapMs : 0).toBeCloseTo(1_600, -1);
  });

  test('a next line the page sent at once and heard 2.4 s late is a pause, not a hole', async () => {
    const r = rig();
    r.handle.speak('One.');
    await r.arrive(0, 2, true);
    r.handle.speak('Two.');
    r.clock.now += 3;
    await r.arrive(1, 1, true);
    r.handle.stop();
    expect(r.played()).toMatchObject({ gaps: 0, pauses: 1 });
  });

  test('20 s of the person\u2019s own talk between two replies is no pause', async () => {
    const r = rig();
    r.handle.speak('One.');
    await r.arrive(0, 2, true);
    r.clock.now += 20;
    r.handle.speak('Two.');
    await r.arrive(1, 1, true);
    r.handle.stop();
    expect(r.played()).toMatchObject({ gaps: 0, pauses: 0 });
  });

  test('an output that was not running when the sound was scheduled makes the count unseen', async () => {
    const state = { value: 'suspended' };
    const r = rig(state);
    r.handle.speak('A line.');
    await r.arrive(0, 2, true);
    r.handle.stop();
    expect(r.played()).toMatchObject({ unseen: 2 });
  });

  test('a decoder that fails on every packet makes the count unseen (not known), never 0 holes', async () => {
    const r = rig({ value: 'running' }, 'fails');
    r.handle.speak('A line.');
    await r.arrive(0, 2, true);
    r.handle.stop();
    expect(r.played()).toMatchObject({ gaps: 0, pauses: 0, unseen: 2 });
  });

  test('a stream that is cut by a stop of the person says what was heard before the stop', async () => {
    const r = rig();
    r.handle.speak('A line.');
    await r.arrive(0, 2);
    r.clock.now += 2;
    await r.arrive(0, 1);
    r.handle.interrupt();
    expect(r.played()).toMatchObject({ gaps: 1 });
    expect(decodeLineFrame(r.sent.at(-1) as string)).toMatchObject({ t: 'hush' });
  });
});
