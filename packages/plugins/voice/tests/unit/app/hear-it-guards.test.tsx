import { afterEach, describe, expect, test } from 'bun:test';
import { installManualClock } from '@ferretry/app/testing';
import { advanceBy } from '../../support/app/clock-until.ts';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { HEAR_IT_LIMITS, HearIt, type HearItClock } from '../../../app/features/settings/reply-voice.tsx';
import { testClassOf } from '../../../app/lib/voice-mode/link-switch.ts';
import type { MicSource, ReplyPlayer } from '../../../app/lib/stream/voice-stream.ts';
import type { SpeakerPort } from '../../../app/lib/voice-chat/ports.ts';
import { createReplyPlayer, type PlayerContext } from '../../../app/lib/stream/reply-player.ts';
import { replyUnit } from '../../support/app/stream-wire.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * "Hear it" must always end: every way the machine can go quiet has a time limit, a plain sentence and Try again. These run the
 * real stream and reply speaker against a fake socket and a fake clock, so each limit is crossed in no real time.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** Timers a suite moves by hand. */
function fakeClock() {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>();
  const clock: HearItClock = {
    after: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return () => void timers.delete(id);
    },
    repeat: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn, every: ms });
      return () => void timers.delete(id);
    },
  };
  return {
    clock,
    running: () => timers.size,
    /** Moves time on, firing what falls due in order, inside `act`. */
    advance: (ms: number) =>
      interact(() => {
        const end = now + ms;
        for (;;) {
          const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
          if (due === undefined) break;
          const [id, timer] = due;
          now = timer.at;
          if (timer.every === undefined) timers.delete(id);
          else timer.at += timer.every;
          timer.fn();
        }
        now = end;
      }),
  };
}

function rig(options: { remainingMs?: number; micFails?: boolean } = {}) {
  const clock = fakeClock();
  const sockets: { listeners: PluginSocketListeners; closed: boolean; sent: (string | Uint8Array)[] }[] = [];
  const client = {
    socket: (_route: string, _params: unknown, listeners: PluginSocketListeners): PluginSocket => {
      const socket = { listeners, closed: false, sent: [] as (string | Uint8Array)[] };
      sockets.push(socket);
      return {
        send: frame => void socket.sent.push(frame as string | Uint8Array),
        close: () => {
          socket.closed = true;
        },
      };
    },
  };
  const state = {
    remaining: options.remainingMs ?? 0,
    spoken: [] as string[],
    players: 0,
    playerClosed: 0,
    /** What the player was told to call when this device's sound decoder cannot open. */
    decoderFailed: undefined as (() => void) | undefined,
  };
  const createPlayer = (onFailed: () => void): ReplyPlayer => {
    state.players += 1;
    state.decoderFailed = onFailed;
    return {
      position: () => undefined,
      play: () => undefined,
      stop: () => undefined,
      remainingMs: () => state.remaining,
      close: () => {
        state.playerClosed += 1;
      },
    };
  };
  const createMic = (): MicSource => ({
    start: async () => {
      if (options.micFails === true) throw new Error('no codec');
    },
    setMuted: () => undefined,
    stop: () => undefined,
  });
  const device: SpeakerPort = {
    supported: true,
    voices: () => [],
    unlock: () => undefined,
    speak: request => void state.spoken.push(request.segments.join(' ')),
    stop: () => undefined,
  };
  const frame = (snapshot: Parameters<typeof replyUnit>[0]) =>
    interact(() => sockets.at(-1)?.listeners.onFrame(replyUnit(snapshot, testClassOf())));
  return {
    clock,
    sockets,
    state,
    client,
    createPlayer,
    createMic,
    device,
    /** The machine's reply voice state, then sound for line 0. */
    reply: (value: 'loading' | 'ready' | 'absent') => frame({ reply: value }),
    started: () => frame({ reply: 'ready', audio: { id: 0, samples: 100, last: false } }),
    finished: () => frame({ reply: 'ready', audio: { id: 0, samples: 0, last: true } }),
    failed: () => frame({ reply: 'ready', audio: { id: 0, samples: 0, last: true, failed: 'reply_voice_failed' } }),
    open: () => interact(() => sockets.at(-1)?.listeners.onOpen?.()),
    close: (code: number) => interact(() => sockets.at(-1)?.listeners.onClose?.('gone', code)),
  };
}

async function show(r: ReturnType<typeof rig>) {
  mounted = await mount(
    <HearIt
      machine="PR3049"
      client={r.client}
      createPlayer={r.createPlayer}
      createMic={r.createMic}
      device={r.device}
      clock={r.clock.clock}
    />,
  );
  const container = mounted.container;
  return {
    text: () => container.textContent ?? '',
    tap: () => interact(() => container.querySelector<HTMLButtonElement>('[data-voice-hear-it]')?.click()),
    again: () => interact(() => container.querySelector<HTMLButtonElement>('[data-voice-try-again]')?.click()),
    hasTryAgain: () => container.querySelector('[data-voice-try-again]') !== null,
  };
}

describe('Hear it on a device that cannot play the machine’s sound (B5-7)', () => {
  test('RED→GREEN (before: it said "Spoken by" while nothing played): a decoder that cannot open says so plainly, stops the stream, and the device reads the line', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('ready');
    await interact(() => r.state.decoderFailed?.());
    expect(page.text()).toContain(
      "This device cannot play PR3049's voice: its sound decoder did not start. This device's own voice read the line instead.",
    );
    expect(page.text()).not.toContain('Spoken by');
    expect(r.state.spoken).toEqual(['Let me check the failing test.']);
    expect(r.sockets.at(-1)?.closed).toBe(true);
    expect(page.hasTryAgain()).toBe(true);
    expect(r.clock.running()).toBe(0);
  });

  test('RED→GREEN (before: "Spoken by" over silence): a decoder that opens and then errors on every frame schedules no sound, so the problem is shown and the device voice reads the line', async () => {
    const r = rig();
    const silent: PlayerContext = {
      currentTime: 0,
      state: 'running',
      destination: {},
      resume: async () => undefined,
      close: async () => undefined,
      createBuffer: () => {
        throw new Error('nothing should be scheduled');
      },
      createBufferSource: () => {
        throw new Error('nothing should be scheduled');
      },
    };
    const real: { scheduled?: () => number; remainingMs: () => number } = { remainingMs: () => 0 };
    mounted = await mount(
      <HearIt
        machine="PR3049"
        client={r.client}
        createPlayer={onFailed => {
          const player = createReplyPlayer(
            silent,
            async () => ({
              engine: 'webcodecs',
              decode: async () => {
                throw new Error('EncodingError: the decoder errored on this frame');
              },
              close: () => undefined,
            }),
            onFailed,
          );
          real.scheduled = player.scheduled;
          return player;
        }}
        createMic={r.createMic}
        device={r.device}
        clock={r.clock.clock}
      />,
    );
    const container = mounted.container;
    await interact(() => container.querySelector<HTMLButtonElement>('[data-voice-hear-it]')?.click());
    await r.open();
    await r.reply('ready');
    await r.started();
    await r.finished();
    // Let the failing decodes settle, then let the drain check run.
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    expect(real.scheduled?.()).toBe(0);
    await r.clock.advance(200);
    const text = container.textContent ?? '';
    expect(text).not.toContain('Spoken by');
    expect(text).toContain("This device cannot play PR3049's voice");
    expect(r.state.spoken).toEqual(['Let me check the failing test.']);
    expect(r.sockets.at(-1)?.closed).toBe(true);
    expect(container.querySelector('[data-voice-try-again]')).not.toBeNull();
    expect(r.clock.running()).toBe(0);
  });

  test('a decoder failure from an earlier test that was stopped changes nothing', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    const old = r.state.decoderFailed;
    await r.close(1006);
    await page.again();
    await interact(() => old?.());
    expect(page.text()).toContain('Asking PR3049 to speak a sentence');
    expect(r.state.spoken).toEqual([]);
  });
});

describe('Hear it never hangs', () => {
  test('a close with no sentence while waiting says so and offers Try again (it used to stay on "Asking…")', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    expect(page.text()).toContain('Asking PR3049 to speak a sentence');
    await r.close(4408);
    expect(page.text()).toContain('PR3049 stopped hearing this device.');
    expect(page.text()).not.toContain('Asking');
    expect(page.hasTryAgain()).toBe(true);
    // Nothing is left to fire.
    expect(r.clock.running()).toBe(0);
  });

  test('any other close says the connection closed before it spoke', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.close(1006);
    expect(page.text()).toContain('The connection to PR3049 closed before it spoke.');
    expect(page.hasTryAgain()).toBe(true);
  });

  test("a stream that ends with the machine's own sentence shows that sentence", async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await interact(() =>
      r.sockets
        .at(-1)
        ?.listeners.onFrame(
          replyUnit(
            { error: { code: 'codec_failed', message: 'The sound codec stopped on this machine.' } } as never,
            testClassOf(),
          ),
        ),
    );
    await r.close(1011);
    expect(page.text()).toContain('The sound codec stopped on this machine.');
  });

  test('a reply voice stuck loading for 15 s says the machine did not answer, and the stream is stopped', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('loading');
    await r.clock.advance(HEAR_IT_LIMITS.answerMs - 1);
    expect(page.text()).toContain('Asking');
    await r.clock.advance(1);
    expect(page.text()).toContain('PR3049 did not answer in 15 seconds.');
    expect(r.sockets.at(-1)?.closed).toBe(true);
    expect(page.hasTryAgain()).toBe(true);
  });

  test('ready but no first sound in 8 s says it did not start speaking', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('ready');
    await r.clock.advance(HEAR_IT_LIMITS.startMs);
    expect(page.text()).toContain('PR3049 did not start speaking. Its reply voice may have failed.');
    expect(r.sockets.at(-1)?.closed).toBe(true);
  });

  test('sound that starts and never finishes in 15 s says it stopped part way', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('ready');
    await r.started();
    await r.clock.advance(HEAR_IT_LIMITS.finishMs);
    expect(page.text()).toContain('PR3049 stopped part way through the sentence.');
  });

  test('sound that finishes but is never heard says no sound came out, and the drain check stops', async () => {
    const r = rig({ remainingMs: 1_000 });
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('ready');
    await r.started();
    await r.finished();
    expect(r.clock.running()).toBeGreaterThan(0);
    await r.clock.advance(1_000 + HEAR_IT_LIMITS.drainSlackMs);
    expect(page.text()).toContain('No sound came out on this device.');
    expect(r.clock.running()).toBe(0);
  });

  test('the whole test is stopped at 30 s whatever step it is in', async () => {
    const r = rig({ remainingMs: 120_000 });
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('ready');
    await r.started();
    await r.finished();
    await r.clock.advance(HEAR_IT_LIMITS.wholeMs);
    expect(page.text()).toContain('The test took too long, so it was stopped.');
  });

  test('a microphone codec that cannot start says so', async () => {
    const r = rig({ micFails: true });
    const page = await show(r);
    await page.tap();
    await r.open();
    await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
    expect(page.text()).toContain('This browser could not start its sound codec.');
    expect(page.hasTryAgain()).toBe(true);
  });

  test('Try again opens a second stream, and that one can succeed', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.close(1006);
    expect(r.sockets).toHaveLength(1);
    await page.again();
    expect(r.sockets).toHaveLength(2);
    expect(page.text()).toContain('Asking');
    await r.open();
    await r.reply('ready');
    await r.started();
    await r.finished();
    r.state.remaining = 0;
    await r.clock.advance(200);
    expect(page.text()).toContain('Spoken by PR3049.');
    expect(page.hasTryAgain()).toBe(false);
  });

  test('a reply that fails after sound began is said, not read twice', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('ready');
    await r.started();
    await r.failed();
    expect(page.text()).toContain("The machine's voice stopped part way.");
    expect(r.state.spoken).toEqual([]);
  });

  test('a reply that fails before any sound hands the line to this device', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('ready');
    await r.failed();
    expect(r.state.spoken).toEqual(['Let me check the failing test.']);
    expect(page.text()).toContain("this device's own voice read it");
  });

  test('a machine with no reply voice hands the line to this device at once', async () => {
    const r = rig();
    const page = await show(r);
    await page.tap();
    await r.open();
    await r.reply('absent');
    expect(r.state.spoken).toEqual(['Let me check the failing test.']);
    expect(r.clock.running()).toBe(0);
  });

  test('a browser with no socket cannot start, and says so', async () => {
    mounted = await mount(
      <HearIt
        machine="PR3049"
        client={{ socket: undefined } as never}
        createPlayer={rig().createPlayer}
        clock={rig().clock.clock}
      />,
    );
    await interact(() => mounted?.container.querySelector<HTMLButtonElement>('[data-voice-hear-it]')?.click());
    expect(mounted.container.textContent).toContain('This browser cannot open a voice stream');
  });

  test("the page's own timers work: a heard sentence ends on the real clock and names who made the sound", async () => {
    const clock = installManualClock();
    const r = rig();
    mounted = await mount(
      <HearIt
        machine="PR3049"
        maker="ElevenLabs"
        client={r.client}
        createPlayer={r.createPlayer}
        createMic={r.createMic}
        device={r.device}
      />,
    );
    await interact(() => mounted?.container.querySelector<HTMLButtonElement>('[data-voice-hear-it]')?.click());
    await r.open();
    await r.reply('ready');
    await r.started();
    await r.finished();
    await interact(() => advanceBy(clock, 300));
    clock.restore();
    expect(mounted.container.textContent).toContain('Spoken by ElevenLabs, through PR3049.');
  });
});
