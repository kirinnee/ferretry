import { afterEach, describe, expect, test } from 'bun:test';
import { loopbackRig } from '../../support/app/loopback-env.ts';
import { outputRig as rig } from '../../support/app/output-env.ts';
import { NOMINAL_DELAY_S } from '../../../app/lib/stream/reply-loopback.ts';
import { replyHeard } from '../../../app/lib/stream/pausable-player.ts';
import { createReplyPlayer } from '../../../app/lib/stream/reply-player.ts';
import {
  createVoiceOutput,
  forgetVoiceOutput,
  holdVoiceOutput,
  reopenVoiceOutput,
  sharedOutputContext,
  unlockVoiceOutput,
  wakeVoiceOutput,
} from '../../../app/lib/stream/media-output.ts';

/**
 * V-11 (B-5): the reply voice and the earcons come out of ONE `<audio>` element fed from a MediaStreamAudioDestinationNode, so iOS
 * treats voice mode as media. Everything the browser gives is a port, so a suite stands in a fake.
 */

describe('the one sound output of voice mode', () => {
  test('makes the context, the stream node and ONE audio element; the element plays the node’s stream inline', () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    expect(output).not.toBeNull();
    expect(r.log).toMatchObject({ contexts: 1, elements: 1, destinations: 1 });
    expect(r.element.srcObject).toBe(r.stream);
    expect(r.element.attributes).toEqual({ playsinline: '' });
    // Nothing plays until the tap starts it.
    expect(r.log.plays).toBe(0);
  });

  test('the shared context writes to the stream node, not to the hardware, and forwards the rest', async () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    const context = output?.context;
    expect(context?.destination).toBe(r.node);
    expect(context?.currentTime).toBe(4);
    expect(context?.outputLatency).toBe(0.02);
    expect(context?.state).toBe('suspended');
    context?.createBufferSource().connect(context.destination);
    expect(r.log.connected).toEqual([r.node]);
    expect(context?.createBuffer(1, 1, 16_000).duration).toBe(0);
    expect(context?.createOscillator().type).toBe('sine');
    expect(context?.createGain().gain).toBeDefined();
    await context?.resume();
    // The page's one output outlives any one player: closing the shared context is a no-op.
    await context?.close();
    expect(r.log).toMatchObject({ resumes: 1, closes: 0 });
  });

  test("the shared context reads the browser's own output clock through, and has none where the browser has none", () => {
    // The echo canceller maps the microphone onto this clock: a main-thread read of currentTime steps 6–9 ms a block (c60).
    const stamped = createVoiceOutput(rig({ timestamp: { contextTime: 3.98, performanceTime: 1234.5 } }).environment);
    expect(stamped?.context.getOutputTimestamp?.()).toEqual({ contextTime: 3.98, performanceTime: 1234.5 });
    const old = createVoiceOutput(rig().environment);
    expect(old?.context.getOutputTimestamp).toBeUndefined();
  });

  test('start resumes the context and plays the element', async () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    output?.start();
    await Promise.resolve();
    expect(r.log).toMatchObject({ resumes: 1, plays: 1 });
    expect(output?.context.destination).toBe(r.node);
  });

  test('release pauses the element and leaves the context for the next tap', () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    output?.start();
    output?.release();
    expect(r.log).toMatchObject({ pauses: 1, closes: 0 });
  });

  test('a browser with no audio has no output and nothing throws', () => {
    const r = rig({ contextFails: true });
    expect(createVoiceOutput(r.environment)).toBeNull();
  });

  test('unlock makes it once for the page, a second tap reuses it and plays again; release pauses it', () => {
    forgetVoiceOutput();
    const r = rig();
    expect(sharedOutputContext()).toBeNull();
    unlockVoiceOutput(r.environment);
    unlockVoiceOutput(r.environment);
    expect(r.log).toMatchObject({ contexts: 1, elements: 1, plays: 2 });
    expect(sharedOutputContext()?.destination).toBe(r.node);
    holdVoiceOutput()();
    expect(r.log.pauses).toBe(1);
    forgetVoiceOutput();
    expect(sharedOutputContext()).toBeNull();
    // Nothing shared: holding and releasing are no-ops, and so is waking it.
    holdVoiceOutput()();
    wakeVoiceOutput();
    expect(r.log.pauses).toBe(1);
  });

  test('where there is no audio, unlock leaves no output and a later tap tries again', () => {
    forgetVoiceOutput();
    unlockVoiceOutput(rig({ contextFails: true }).environment);
    expect(sharedOutputContext()).toBeNull();
    const r = rig();
    unlockVoiceOutput(r.environment);
    expect(sharedOutputContext()).not.toBeNull();
    forgetVoiceOutput();
  });
});

describe('the output is opened again once the microphone is live (Android: a voice-call sink, not a media one)', () => {
  afterEach(() => forgetVoiceOutput());

  test('reopen hands the SAME element the SAME stream again and plays it: a new load, so a new sink; nothing else is made', async () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    output?.start();
    await Promise.resolve();
    expect(r.log.sources).toEqual([r.stream]);
    output?.reopen();
    await Promise.resolve();
    expect(r.log.sources).toEqual([r.stream, r.stream]);
    expect(r.log).toMatchObject({ contexts: 1, elements: 1, destinations: 1, plays: 2, closes: 0 });
    expect(r.element.attributes).toEqual({ playsinline: '' });
    // The sound still goes to the stream node the element plays, not to the hardware.
    expect(output?.context.destination).toBe(r.node);
  });

  test('a reopen the browser refuses sends the sound to the real destination, like any refused play', async () => {
    const codes: string[] = [];
    const r = rig();
    const output = createVoiceOutput(r.environment, code => codes.push(code));
    output?.start();
    await Promise.resolve();
    r.failPlays(true);
    output?.reopen();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(output?.context.destination).toBe(r.hardware);
    expect(codes).toEqual(['NotAllowedError']);
  });

  test('the page-level call reopens the shared output on every call, and is a no-op where there is none', () => {
    forgetVoiceOutput();
    reopenVoiceOutput();
    const r = rig();
    unlockVoiceOutput(r.environment);
    reopenVoiceOutput();
    reopenVoiceOutput();
    expect(r.log.sources).toHaveLength(3);
  });
});

describe('a play that fails is not lost sound (V-11 review H2)', () => {
  afterEach(() => forgetVoiceOutput());

  test('a refused play sends the sound to the real destination and logs a code, never the message', async () => {
    const codes: string[] = [];
    const r = rig({ playFails: true });
    const output = createVoiceOutput(r.environment, code => codes.push(code));
    expect(output?.context.destination).toBe(r.node);
    output?.start();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(output?.context.destination).toBe(r.hardware);
    // A code only: the error's name, never its message.
    expect(codes).toEqual(['NotAllowedError']);
  });

  test('a failure that is not an Error is logged as "unknown"', async () => {
    const codes: string[] = [];
    const r = rig();
    r.element.play = () => Promise.reject('refused');
    createVoiceOutput(r.environment, code => codes.push(code))?.start();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(codes).toEqual(['unknown']);
  });

  test('waking a paused element plays it again, and the sound goes back to the stream when it plays', async () => {
    const r = rig({ playFails: true });
    const output = createVoiceOutput(r.environment);
    output?.start();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(output?.context.destination).toBe(r.hardware);
    r.failPlays(false);
    output?.ensurePlaying();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(r.log.plays).toBe(2);
    expect(output?.context.destination).toBe(r.node);
    // Playing: waking again asks for nothing.
    output?.ensurePlaying();
    expect(r.log.plays).toBe(2);
  });

  test('waking after the OS paused the element (not a failed start) plays it, and resumes a suspended context', async () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    output?.start();
    await Promise.resolve();
    r.element.pause();
    output?.ensurePlaying();
    await Promise.resolve();
    expect(r.log).toMatchObject({ plays: 2, resumes: 2 });
  });

  test('the page-level wake reaches the shared output', async () => {
    forgetVoiceOutput();
    const r = rig();
    unlockVoiceOutput(r.environment);
    await Promise.resolve();
    wakeVoiceOutput(); // playing already: nothing
    expect(r.log.plays).toBe(1);
    r.element.pause();
    wakeVoiceOutput();
    expect(r.log.plays).toBe(2);
  });
});

describe('two panels, one element (V-11 review L4)', () => {
  afterEach(() => forgetVoiceOutput());

  test('the element is paused only when the last holder lets go', () => {
    forgetVoiceOutput();
    const r = rig();
    unlockVoiceOutput(r.environment);
    const first = holdVoiceOutput();
    const second = holdVoiceOutput();
    first();
    expect(r.log.pauses).toBe(0);
    first(); // a second call from the same holder changes nothing
    expect(r.log.pauses).toBe(0);
    second();
    expect(r.log.pauses).toBe(1);
  });
});

describe('the reply audio route: direct, or a local loopback behind a setting', () => {
  afterEach(() => forgetVoiceOutput());
  const later = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

  const withLoopback = (over: Parameters<typeof loopbackRig>[0] = {}, route: 'direct' | 'loopback' = 'loopback') => {
    const r = rig({ timestamp: { contextTime: 3.98, performanceTime: 1234.5 } });
    const l = loopbackRig(over);
    const environment = { ...r.environment, route: () => route, createPeer: l.factory, connectDeadlineMs: 30 };
    return { r, l, environment };
  };

  test('direct (the default): reopen makes no peer connection and the element keeps the node’s stream', async () => {
    const { r, l, environment } = withLoopback({}, 'direct');
    const output = createVoiceOutput(environment);
    output?.start();
    output?.reopen();
    await later();
    expect(l.log.created).toBe(0);
    expect(r.element.srcObject).toBe(r.stream);
  });

  test('loopback: after the mic-first reopen the element plays the pair’s remote stream, and the sound still goes to the node', async () => {
    const { r, l, environment } = withLoopback();
    const output = createVoiceOutput(environment);
    output?.start();
    output?.reopen();
    await later();
    expect(l.log.created).toBe(2);
    expect(r.element.srcObject).toBe(l.remote);
    expect(output?.context.destination).toBe(r.node);
    // Direct first (the tap's unlock and the reopen), the loopback behind it; each a new load, so a new sink.
    expect(r.log.sources).toEqual([r.stream, r.stream, l.remote]);
  });

  test('until the pair is up the element plays the direct stream: the first reply is not lost waiting', async () => {
    const { r, environment } = withLoopback({ autoConnect: false });
    const output = createVoiceOutput(environment);
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(r.stream);
    expect(output?.context.destination).toBe(r.node);
  });

  test('fallback: a pair that does not connect by the deadline leaves the start direct and says so by code', async () => {
    const codes: string[] = [];
    const { r, l, environment } = withLoopback({ autoConnect: false });
    const output = createVoiceOutput(environment, code => codes.push(code));
    output?.start();
    output?.reopen();
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(codes).toEqual(['loopback-timeout']);
    expect(r.element.srcObject).toBe(r.stream);
    expect(l.log.closed).toBe(2);
  });

  test('fallback: a pair lost mid-session puts the element back on the direct stream, plays it, and says so by code', async () => {
    const codes: string[] = [];
    const { r, l, environment } = withLoopback();
    const output = createVoiceOutput(environment, code => codes.push(code));
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(l.remote);
    const plays = r.log.plays;
    l.peers[0]?.state('failed');
    await later();
    expect(codes).toEqual(['loopback-lost']);
    expect(r.element.srcObject).toBe(r.stream);
    expect(r.log.plays).toBe(plays + 1);
    expect(output?.context.outputLatency).toBe(0.02);
  });

  test('the word clock follows the speaker: the loopback’s delay is added to the output latency and taken off the clock stamp', async () => {
    const { l, environment } = withLoopback();
    const output = createVoiceOutput(environment);
    expect(output?.context.outputLatency).toBe(0.02);
    output?.start();
    output?.reopen();
    await later();
    expect(output?.context.outputLatency).toBeCloseTo(0.02 + NOMINAL_DELAY_S, 6);
    expect(output?.context.getOutputTimestamp?.().contextTime).toBeCloseTo(3.98 - NOMINAL_DELAY_S, 6);
    expect(output?.context.getOutputTimestamp?.().performanceTime).toBe(1234.5);
    expect(l.log.created).toBe(2);
  });

  test('a reopen that finds the setting off closes the pair and goes back to direct; release closes it too', async () => {
    let route: 'direct' | 'loopback' = 'loopback';
    const r = rig();
    const l = loopbackRig();
    const output = createVoiceOutput({ ...r.environment, route: () => route, createPeer: l.factory });
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(l.remote);
    route = 'direct';
    output?.reopen();
    expect(l.log.closed).toBe(2);
    expect(r.element.srcObject).toBe(r.stream);
    route = 'loopback';
    output?.reopen();
    await later();
    output?.release();
    expect(l.log.closed).toBe(4);
    expect(r.element.srcObject).toBe(r.stream);
  });

  test('a pair that connects after a newer reopen or a release is closed and never used', async () => {
    const { r, l, environment } = withLoopback({ autoConnect: false });
    const output = createVoiceOutput(environment);
    output?.start();
    output?.reopen();
    await later();
    output?.release();
    l.connect();
    await later();
    expect(r.element.srcObject).toBe(r.stream);
  });

  test('no peer connections in the browser: loopback chosen, direct played, nothing thrown', async () => {
    const r = rig();
    const output = createVoiceOutput({ ...r.environment, route: () => 'loopback' });
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(r.stream);
  });
});

describe('the loopback keeps its deadline through playback, watches both ends and is cancelled at once (fix round 1)', () => {
  afterEach(() => forgetVoiceOutput());
  const later = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
  const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

  const setup = (over: Parameters<typeof loopbackRig>[0] = {}, deadlineMs = 40) => {
    const r = rig({ timestamp: { contextTime: 3.98, performanceTime: 1234.5 } });
    const l = loopbackRig(over);
    const codes: string[] = [];
    const environment = {
      ...r.environment,
      route: () => 'loopback' as const,
      createPeer: l.factory,
      connectDeadlineMs: deadlineMs,
    };
    const output = createVoiceOutput(environment, code => codes.push(code));
    return { r, l, codes, output };
  };

  test('finding 1: a connected pair whose remote play() is refused puts the element back on Direct, keeps the sound audible and logs loopback-fallback', async () => {
    const { r, l, codes, output } = setup();
    r.playPolicy(source => (source === l.remote ? 'fail' : 'ok'));
    output?.start();
    output?.reopen();
    await wait(10);
    expect(codes).toEqual(['loopback-fallback']);
    expect(r.element.srcObject).toBe(r.stream);
    expect(r.element.paused).toBe(false);
    // Nothing is left wired to a dead stream: new sound goes to the node, which the direct stream plays.
    expect(output?.context.destination).toBe(r.node);
    expect(output?.context.outputLatency).toBe(0.02);
    expect(l.log.closed).toBe(2);
  });

  test('finding 1: a remote play() that never answers is given up at the deadline: Direct again, both peers closed, loopback-fallback logged', async () => {
    const { r, l, codes, output } = setup();
    r.playPolicy(source => (source === l.remote ? 'hang' : 'ok'));
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(l.remote);
    await wait(80);
    expect(codes).toEqual(['loopback-fallback']);
    expect(r.element.srcObject).toBe(r.stream);
    expect(output?.context.outputLatency).toBe(0.02);
    expect(l.log.closed).toBe(2);
  });

  test('finding 1: a connected pair is not switched in while sound is queued, only once the queue has played out; a queue that outlasts the deadline stays Direct', async () => {
    const queued = (output: ReturnType<typeof createVoiceOutput>, until: number): void => {
      const source = output?.context.createBufferSource();
      if (source === undefined) throw new Error('no source');
      source.buffer = { duration: until - 4 };
      source.start(4);
    };
    const first = setup({}, 400);
    first.output?.start();
    queued(first.output, 4.5); // sounding until 4.5 on the context's clock (now 4)
    first.output?.reopen();
    await wait(10);
    expect(first.r.element.srcObject).toBe(first.r.stream);
    first.r.setTime(4.6);
    await wait(90);
    expect(first.r.element.srcObject).toBe(first.l.remote);
    expect(first.codes).toEqual([]);
    forgetVoiceOutput();
    const second = setup({}, 40);
    second.output?.start();
    queued(second.output, 60);
    second.output?.reopen();
    await wait(80);
    expect(second.r.element.srcObject).toBe(second.r.stream);
    expect(second.codes).toEqual(['loopback-fallback']);
    expect(second.l.log.closed).toBe(2);
  });

  test('finding 2: the RECEIVING end going away alone sends the element back to Direct, closes both peers and logs it', async () => {
    const { r, l, codes, output } = setup();
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(l.remote);
    l.peers[1]?.state('disconnected');
    expect(codes).toEqual(['loopback-lost']);
    expect(r.element.srcObject).toBe(r.stream);
    expect(l.log.closed).toBe(2);
  });

  test('finding 3: a stop or restart closes a pair that is still negotiating at once, not when it connects or times out', async () => {
    const { l, r, output } = setup({ autoConnect: false });
    output?.start();
    output?.reopen();
    output?.release();
    expect(l.log.created).toBe(2);
    expect(l.log.closed).toBe(2);
    output?.reopen();
    output?.reopen(); // a restart before the first attempt ended
    expect(l.log.created).toBe(6);
    expect(l.log.closed).toBe(4);
    output?.release();
    expect(l.log.closed).toBe(6);
    expect(r.element.srcObject).toBe(r.stream);
    await wait(80);
    expect(l.log.closed).toBe(6);
  });
});

describe('a reply that arrives during the handoff is held, not rendered into nothing (fix round 2)', () => {
  afterEach(() => forgetVoiceOutput());
  const later = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
  const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
  const clip = { engine: 'wasm' as const, decode: async () => new Float32Array(1_600), close: () => undefined };

  /** The element accepts Direct at once; the remote stream's `play()` answers only when the test says. */
  const handoffRig = (deadlineMs: number) => {
    const r = rig({ timestamp: { contextTime: 3.98, performanceTime: 1234.5 } });
    const l = loopbackRig();
    const codes: string[] = [];
    const output = createVoiceOutput(
      { ...r.environment, route: () => 'loopback', createPeer: l.factory, connectDeadlineMs: deadlineMs },
      code => codes.push(code),
    );
    const direct = r.element.play;
    let answer: (() => void) | undefined;
    r.element.play = () =>
      r.element.srcObject === l.remote
        ? new Promise<void>(resolve => {
            answer = resolve;
          })
        : direct();
    const player = createReplyPlayer(output?.context, async () => clip);
    return { r, l, codes, output, player, answer: () => answer?.() };
  };

  test('remote play() pending, a reply queued after the swap, the deadline fires: the whole clip plays on Direct afterwards, and nothing was heard during the wait', async () => {
    const { r, l, codes, output, player } = handoffRig(60);
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(l.remote); // swapped; the remote play() is pending
    player.play([Uint8Array.of(1)], 1_600, 0); // 100 ms of reply arrives now
    await later();
    // Held: nothing was rendered into the silent stream, nothing is "heard", and barge-in is not armed.
    expect(player.scheduled?.()).toBe(0);
    expect(r.log.connected).toEqual([]);
    expect(replyHeard(player)).toBe(false);
    r.setTime(4.2);
    expect(replyHeard(player)).toBe(false);
    await wait(80);
    expect(codes).toEqual(['loopback-fallback']);
    expect(r.element.srcObject).toBe(r.stream);
    // The held clip is scheduled in full, onto the stream the element plays.
    expect(player.scheduled?.()).toBe(1);
    expect(r.log.connected).toEqual([r.node]);
    expect(replyHeard(player)).toBe(true);
    expect(player.remainingMs()).toBeGreaterThan(0);
  });

  test('remote play() resolves: the held clip plays on the remote, and is heard only from when it is audible there', async () => {
    const { r, l, codes, output, player, answer } = handoffRig(500);
    output?.start();
    output?.reopen();
    await later();
    expect(r.element.srcObject).toBe(l.remote);
    player.play([Uint8Array.of(1)], 1_600, 0);
    await later();
    expect(player.scheduled?.()).toBe(0);
    expect(replyHeard(player)).toBe(false);
    answer();
    await later();
    expect(codes).toEqual([]);
    expect(r.element.srcObject).toBe(l.remote);
    expect(player.scheduled?.()).toBe(1);
    // Scheduled at 4.15; audible on the remote from 4.15 + the loopback's delay, so not before.
    r.setTime(4.15);
    expect(replyHeard(player)).toBe(false);
    r.setTime(4.15 + NOMINAL_DELAY_S + 0.05);
    expect(replyHeard(player)).toBe(true);
  });

  test('a stop during the wait drops the held reply', async () => {
    const { r, output, player } = handoffRig(40);
    output?.start();
    output?.reopen();
    await later();
    player.play([Uint8Array.of(1)], 1_600, 0);
    await later();
    player.stop();
    await wait(60);
    expect(r.element.srcObject).toBe(r.stream);
    expect(player.scheduled?.()).toBe(0);
  });

  test('Direct (the default) never holds: the reply is scheduled at once', async () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    output?.start();
    output?.reopen();
    const player = createReplyPlayer(output?.context, async () => clip);
    player.play([Uint8Array.of(1)], 1_600, 0);
    await later();
    expect(output?.context.handoff?.()).toBeNull();
    expect(player.scheduled?.()).toBe(1);
  });
});
