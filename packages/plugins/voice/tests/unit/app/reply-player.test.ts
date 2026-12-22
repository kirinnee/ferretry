import { describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import { advanceBy } from '../../support/app/clock-until.ts';
import { UNIT_SAMPLES, framesFor } from '../../../contract/index.ts';
import type { PacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { replyHeard } from '../../../app/lib/stream/pausable-player.ts';
import { createReplyPlayer, PLAYBACK_LEAD_S, type PlayerContext } from '../../../app/lib/stream/reply-player.ts';

/** A stand-in for the Opus decoder: a packet's first byte is the level of its 40 ms (/ 128), so the sound can be read off what is scheduled. */
const fakeDecoder = (
  log: { opened: number; closed: number; decoded: number } = { opened: 0, closed: 0, decoded: 0 },
) => ({
  log,
  open: async (): Promise<PacketDecoder> => {
    log.opened += 1;
    return {
      engine: 'wasm',
      decode: async packet => {
        log.decoded += 1;
        return new Float32Array(UNIT_SAMPLES).fill((packet[0] ?? 0) / 128);
      },
      close: () => {
        log.closed += 1;
      },
    };
  },
});

/** The packets of `samples` samples of sound at `level` (0-127): one per 40 ms frame. */
const sound = (samples: number, level = 0): Uint8Array[] =>
  Array.from({ length: framesFor(samples) }, () => Uint8Array.of(level));

/** Lets what is being decoded be scheduled: decoding is one packet at a time, in order. */
const flush = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

function fakeContext() {
  const started: { at: number; seconds: number; level: number }[] = [];
  const stopped: number[] = [];
  const state = { time: 10, state: 'suspended', resumes: 0, suspends: 0, closes: 0, stopFails: false };
  const context: PlayerContext = {
    get currentTime() {
      return state.time;
    },
    get state() {
      return state.state;
    },
    destination: {},
    resume: async () => {
      state.resumes += 1;
      state.state = 'running';
    },
    suspend: async () => {
      state.suspends += 1;
      state.state = 'suspended';
    },
    close: async () => {
      state.closes += 1;
    },
    createBuffer: (_channels, length, rate) => {
      let first = 0;
      return {
        duration: length / rate,
        copyToChannel: source => {
          first = source[0] ?? 0;
        },
        get level() {
          return first;
        },
      } as ReturnType<PlayerContext['createBuffer']>;
    },
    createBufferSource: () => {
      const source = {
        buffer: undefined as unknown,
        connect: () => undefined,
        onended: null as (() => void) | null,
        start(at: number) {
          const buffer = source.buffer as { duration: number; level: number };
          started.push({ at, seconds: buffer.duration, level: buffer.level });
        },
        stop() {
          if (state.stopFails) throw new Error('already ended');
          stopped.push(started.length);
        },
      };
      return source;
    },
  };
  return { context, started, stopped, state };
}

describe('the reply player', () => {
  const make = (context: PlayerContext) => {
    const decoder = fakeDecoder();
    return { player: createReplyPlayer(context, decoder.open), decoder };
  };

  test('is unlocked at once, and schedules each piece to start where the last one ends, so speech has no gap', async () => {
    const { context, started, state } = fakeContext();
    const { player } = make(context);
    expect(state.resumes).toBe(1);
    player.play(sound(3_200, 64), 3_200, 0);
    player.play(sound(3_200), 3_200, 0);
    player.play(sound(1_600), 1_600, 0);
    await flush();
    expect(started.map(part => part.seconds)).toEqual([0.2, 0.2, 0.1]);
    expect(started[0]?.at).toBeCloseTo(10 + PLAYBACK_LEAD_S, 5);
    expect(started[1]?.at).toBeCloseTo(10 + PLAYBACK_LEAD_S + 0.2, 5);
    expect(started[2]?.at).toBeCloseTo(10 + PLAYBACK_LEAD_S + 0.4, 5);
    expect(started[0]?.level).toBeCloseTo(0.5, 3);
    expect(player.remainingMs()).toBeCloseTo((PLAYBACK_LEAD_S + 0.5) * 1000, 3);
  });

  test("only the samples that are sound are played: the zero padding of a line's last frame is cut", async () => {
    const { context, started } = fakeContext();
    const { player } = make(context);
    player.play(sound(700), 700, 0); // two frames of 640, 700 of them sound
    await flush();
    expect(started).toHaveLength(1);
    expect(started[0]?.seconds).toBeCloseTo(700 / 16_000, 6);
  });

  test('a decoder that could not open is left alone at close', async () => {
    const { context } = fakeContext();
    const player = createReplyPlayer(context, async () => {
      throw new Error('no decoder');
    });
    player.play(sound(640), 640, 0);
    await flush();
    expect(() => player.close()).not.toThrow();
    await flush();
  });

  test('RED→GREEN B5-7 (before: a decoder that could not open was silent, and the page said the machine had spoken): it is told once, and failed() says so', async () => {
    const { context, started } = fakeContext();
    let told = 0;
    const player = createReplyPlayer(
      context,
      async () => {
        throw new Error('EvalError: the worker may not compile its codec');
      },
      () => {
        told += 1;
      },
    );
    await flush();
    expect(told).toBe(1);
    expect(player.failed?.()).toBe(true);
    player.play(sound(640), 640, 0);
    await flush();
    expect(told).toBe(1);
    expect(started).toHaveLength(0);
  });

  test('scheduled() counts the pieces of sound that really reached the output: 0 when every decode fails', async () => {
    const { context } = fakeContext();
    const { player } = make(context);
    expect(player.scheduled?.()).toBe(0);
    player.play(sound(640), 640, 0);
    player.play(sound(640), 640, 0);
    await flush();
    expect(player.scheduled?.()).toBe(2);
    const broken = createReplyPlayer(fakeContext().context, async () => ({
      engine: 'webcodecs',
      decode: async () => {
        throw new Error('errored on every frame');
      },
      close: () => undefined,
    }));
    broken.play(sound(640), 640, 0);
    await flush();
    expect(broken.scheduled?.()).toBe(0);
  });

  test('a decoder that opens is not failed, and a decode that fails later never marks it failed', async () => {
    const { context } = fakeContext();
    let told = 0;
    const player = createReplyPlayer(
      context,
      async () => ({
        engine: 'webcodecs',
        decode: async () => {
          throw new Error('one bad packet');
        },
        close: () => undefined,
      }),
      () => {
        told += 1;
      },
    );
    player.play(sound(640), 640, 0);
    await flush();
    expect(player.failed?.()).toBe(false);
    expect(told).toBe(0);
  });

  test('RED→GREEN B5-7 (before: it opened on the first sound, so the first sound waited for it): the decoder opens at once, inside the tap, and only once', async () => {
    const { context, state } = fakeContext();
    const { player, decoder } = make(context);
    expect(decoder.log.opened).toBe(1);
    player.play(sound(640), 640, 0);
    player.play(sound(640), 640, 0);
    await flush();
    expect(decoder.log.opened).toBe(1);
    expect(decoder.log.decoded).toBe(2);
    player.close();
    await flush();
    expect(decoder.log.closed).toBe(1);
    expect(state.closes).toBe(1);
  });

  test('a unit that arrives late starts when it arrives, and the gap is the machine’s, not invented here', async () => {
    const { context, started, state } = fakeContext();
    const { player } = make(context);
    player.play(sound(3_200), 3_200, 0);
    await flush();
    state.time = 20;
    player.play(sound(3_200), 3_200, 0);
    await flush();
    expect(started[1]?.at).toBeCloseTo(20 + PLAYBACK_LEAD_S, 5);
    state.time = 40;
    expect(player.remainingMs()).toBe(0);
  });

  test('an empty piece is nothing, and a suspended context is woken by the next piece', async () => {
    const { context, started, state } = fakeContext();
    const { player } = make(context);
    player.play([], 0, 0);
    await flush();
    expect(started).toHaveLength(0);
    state.state = 'suspended';
    player.play(sound(10), 10, 0);
    await flush();
    expect(state.resumes).toBe(2);
  });

  test('stop silences everything queued, drops what was still being decoded, and starts the schedule afresh; stopping what already ended is fine', async () => {
    const { context, started, stopped, state } = fakeContext();
    const { player } = make(context);
    player.play(sound(3_200), 3_200, 0);
    player.play(sound(3_200), 3_200, 0);
    await flush();
    player.play(sound(3_200), 3_200, 0); // decoding when the person cuts it off
    player.stop();
    await flush();
    expect(stopped).toHaveLength(2);
    expect(started).toHaveLength(2); // the one being decoded is never scheduled
    expect(player.remainingMs()).toBeGreaterThan(-1);
    player.play(sound(3_200), 3_200, 0);
    await flush();
    expect(started.at(-1)?.at).toBeCloseTo(10 + PLAYBACK_LEAD_S, 5);
    state.stopFails = true;
    player.stop();
  });

  test("sound that is decoded in order is scheduled in order, whatever the decoder's own speed", async () => {
    const clock = installManualClock();
    const { context, started } = fakeContext();
    const slowThenFast: PacketDecoder = {
      engine: 'wasm',
      decode: async packet => {
        if (packet[0] === 1) await new Promise(resolve => setTimeout(resolve, 15));
        return new Float32Array(UNIT_SAMPLES).fill((packet[0] ?? 0) / 128);
      },
      close: () => undefined,
    };
    const player = createReplyPlayer(context, async () => slowThenFast);
    player.play([Uint8Array.of(1)], 640, 0);
    player.play([Uint8Array.of(2)], 640, 0);
    await advanceBy(clock, 60);
    clock.restore();
    expect(started.map(part => Math.round(part.level * 128))).toEqual([1, 2]);
  });

  test('a decoder that fails loses that sound, not the player', async () => {
    const { context, started } = fakeContext();
    let calls = 0;
    const player = createReplyPlayer(context, async () => ({
      engine: 'wasm',
      decode: async () => {
        calls += 1;
        if (calls === 1) throw new Error('the worker died');
        return new Float32Array(UNIT_SAMPLES).fill(0.25);
      },
      close: () => undefined,
    }));
    player.play([Uint8Array.of(1)], 640, 0);
    player.play([Uint8Array.of(1)], 640, 0);
    await flush();
    expect(started).toHaveLength(1);
  });

  test('a piece that has ended is forgotten, and close stops and closes the context', async () => {
    const { context, state } = fakeContext();
    const { player } = make(context);
    player.play(sound(3_200), 3_200, 0);
    await flush();
    player.close();
    expect(state.closes).toBe(1);
  });

  test('V2: it says where the person’s ears are: the line sounding and how much of it was heard, every line before it whole', async () => {
    const { context, state } = fakeContext();
    const { player } = make(context);
    expect(player.position()).toBeUndefined();
    // Line 0 is two 0.2 s units (10.15–10.55), line 1 one (10.55–10.75).
    player.play(sound(3_200), 3_200, 0);
    player.play(sound(3_200), 3_200, 0);
    player.play(sound(3_200), 3_200, 1);
    await flush();
    state.time = 10;
    expect(player.position()).toEqual({ id: 0, samples: 0 });
    state.time = 10.45;
    expect(player.position()).toEqual({ id: 0, samples: 4_800 });
    state.time = 10.6;
    expect(player.position()).toEqual({ id: 1, samples: 800 });
    // Everything played: the newest line, heard whole. A cut now is "all of it", not "nothing".
    state.time = 12;
    expect(player.position()).toEqual({ id: 1, samples: 3_200 });
    player.stop();
    expect(player.position()).toBeUndefined();
  });

  test('V2: the sound the output still holds is not counted as heard', async () => {
    const { context, state } = fakeContext();
    (context as { outputLatency?: number }).outputLatency = 0.1;
    const { player } = make(context);
    player.play(sound(3_200), 3_200, 4);
    await flush();
    state.time = 10.35; // started 10.15: 0.2 s in, less the 0.1 s the output still holds
    expect(player.position()).toEqual({ id: 4, samples: 1_600 });
    state.time = 10.45;
    expect(player.position()).toEqual({ id: 4, samples: 3_200 });
  });

  test('without a context of its own it uses the browser’s', async () => {
    const real = (globalThis as { AudioContext?: unknown }).AudioContext;
    const { context } = fakeContext();
    // biome-ignore lint/complexity/useArrowFunction: the player calls it with `new`, which an arrow function cannot take
    (globalThis as { AudioContext?: unknown }).AudioContext = function () {
      return context;
    };
    try {
      const player = createReplyPlayer(undefined, fakeDecoder().open);
      player.play(sound(10), 10, 0);
      await flush();
      expect(player.remainingMs()).toBeGreaterThan(0);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = real;
    }
  });

  test('a context that refuses to resume does not break playing', async () => {
    const { context } = fakeContext();
    context.resume = async () => {
      throw new Error('not allowed');
    };
    const { player } = make(context);
    expect(() => player.play(sound(10), 10, 0)).not.toThrow();
    await flush();
  });
});

describe('pausing the reply in place (noise plan N1)', () => {
  const make = (context: PlayerContext) => createReplyPlayer(context, fakeDecoder().open);

  test('pause freezes the audio clock, drops nothing, and resume carries on from the same place', async () => {
    const { context, started, stopped, state } = fakeContext();
    const player = make(context);
    player.play(sound(3_200, 64), 3_200, 0);
    await flush();
    expect(state.resumes).toBe(1);
    expect(player.paused?.()).toBe(false);
    player.pause?.();
    expect(player.paused?.()).toBe(true);
    expect(state.suspends).toBe(1);
    // Nothing was stopped or forgotten: what was scheduled is still there, and a second pause is one pause.
    expect(stopped).toEqual([]);
    player.pause?.();
    expect(state.suspends).toBe(1);
    expect(started).toHaveLength(1);
    player.resume?.();
    expect(player.paused?.()).toBe(false);
    expect(state.resumes).toBe(2);
    expect(stopped).toEqual([]);
    // A resume with no pause is nothing.
    player.resume?.();
    expect(state.resumes).toBe(2);
  });

  test('sound that arrives while paused is scheduled but does NOT wake the context', async () => {
    const { context, started, state } = fakeContext();
    const player = make(context);
    player.play(sound(3_200, 64), 3_200, 0);
    await flush();
    player.pause?.();
    const resumes = state.resumes;
    player.play(sound(3_200, 64), 3_200, 0);
    await flush();
    expect(started).toHaveLength(2);
    expect(state.resumes).toBe(resumes);
    expect(state.state).toBe('suspended');
  });

  test('a stop gives the pause back, so the next reply is heard', async () => {
    const { context, state } = fakeContext();
    const player = make(context);
    player.play(sound(3_200, 64), 3_200, 0);
    await flush();
    player.pause?.();
    const resumes = state.resumes;
    player.stop();
    expect(player.paused?.()).toBe(false);
    expect(state.resumes).toBe(resumes + 1);
  });

  test('a context that cannot suspend leaves the player unpaused', async () => {
    const { context, state } = fakeContext();
    const bare: PlayerContext = { ...context, suspend: undefined };
    const player = make(Object.assign(bare, { state: 'running' }));
    player.play(sound(3_200, 64), 3_200, 0);
    await flush();
    player.pause?.();
    expect(player.paused?.()).toBe(false);
    expect(state.suspends).toBe(0);
  });

  test('a listener is told the exact samples and moment of each piece it schedules, and the moment of a stop', async () => {
    const { context, started, state } = fakeContext();
    const heard: { samples: Float32Array; at: number }[] = [];
    const cuts: number[] = [];
    const player = createReplyPlayer(context, fakeDecoder().open, undefined, {
      onSound: (samples, at) => void heard.push({ samples, at }),
      onCut: at => void cuts.push(at),
    });
    player.play(sound(1_280, 64), 1_280, 0);
    await flush();
    expect(heard).toHaveLength(1);
    expect(heard[0]?.at).toBe(started[0]?.at as number);
    expect(heard[0]?.at).toBeCloseTo(state.time + PLAYBACK_LEAD_S, 6);
    expect(heard[0]?.samples).toHaveLength(1_280);
    expect(heard[0]?.samples.every(sample => sample === 0.5)).toBe(true);
    player.play(sound(640, 32), 640, 0);
    await flush();
    // The second piece lands exactly where the first ended.
    expect(heard[1]?.at).toBeCloseTo((heard[0]?.at as number) + 1_280 / 16_000, 6);
    expect(heard[1]?.samples.every(sample => sample === 0.25)).toBe(true);
    state.time = 10.5;
    player.stop();
    expect(cuts).toEqual([10.5]);
  });

  test('a piece that was cut before it was decoded is never told, and a player with no listener works as before', async () => {
    const { context } = fakeContext();
    const heard: number[] = [];
    const player = createReplyPlayer(context, fakeDecoder().open, undefined, {
      onSound: () => void heard.push(1),
      onCut: () => undefined,
    });
    player.play(sound(640, 64), 640, 0);
    player.stop();
    await flush();
    expect(heard).toEqual([]);
    const plain = createReplyPlayer(fakeContext().context, fakeDecoder().open);
    plain.play(sound(640, 64), 640, 0);
    await flush();
    expect(plain.scheduled?.()).toBe(1);
    plain.stop();
  });
});

describe('the reply is HEARD on the speaker’s clock (fix round 1, finding 4)', () => {
  /** A context whose sound is heard `lag` later than the context says: the loopback's own delay, folded into `outputLatency` as the output publishes it. */
  const lagged = (base: PlayerContext, lag: number): PlayerContext =>
    Object.create(base, { replyLagS: { value: lag }, outputLatency: { value: lag } }) as PlayerContext;

  test('through the loopback it arms when the reply is audible and disarms only once the receiver has played it out', async () => {
    const { context, state } = fakeContext();
    const decoder = fakeDecoder();
    const player = createReplyPlayer(lagged(context, 0.1), decoder.open);
    player.play(sound(1_600), 1_600, 0); // 100 ms of sound, scheduled to start at 10.15 on the context's clock
    await flush();
    const armed = (time: number): boolean => {
      state.time = time;
      return replyHeard(player);
    };
    // Scheduled at 10.0 but not audible before 10.25 (10.15 + the 100 ms the loopback adds): never armed early.
    expect(armed(10)).toBe(false);
    expect(armed(10.24)).toBe(false);
    expect(armed(10.26)).toBe(true);
    // The queue ended at 10.25 on the render clock, yet the last 70 ms are still in the receiver's buffer at 10.28: still heard.
    expect(armed(10.28)).toBe(true);
    expect(armed(10.34)).toBe(true);
    expect(armed(10.36)).toBe(false);
  });

  test('a stop closes the window and a later reply opens its own', async () => {
    const { context, state } = fakeContext();
    const player = createReplyPlayer(lagged(context, 0.1), fakeDecoder().open);
    player.play(sound(1_600), 1_600, 0);
    await flush();
    state.time = 10.3;
    expect(replyHeard(player)).toBe(true);
    player.stop();
    expect(replyHeard(player)).toBe(false);
    state.time = 20;
    player.play(sound(1_600), 1_600, 1);
    await flush();
    expect(replyHeard(player)).toBe(false);
    state.time = 20.26;
    expect(replyHeard(player)).toBe(true);
  });

  test('Direct (no lag) keeps the clock it always had: armed from the moment the sound is scheduled, disarmed when the queue ends', async () => {
    const { context, state } = fakeContext();
    const player = createReplyPlayer(context, fakeDecoder().open);
    player.play(sound(1_600), 1_600, 0);
    await flush();
    expect(replyHeard(player)).toBe(true);
    expect(player.heardMs?.()).toBe(player.remainingMs());
    state.time = 10.24;
    expect(replyHeard(player)).toBe(true);
    expect(player.heardMs?.()).toBe(player.remainingMs());
    state.time = 10.26;
    expect(replyHeard(player)).toBe(false);
  });
});
