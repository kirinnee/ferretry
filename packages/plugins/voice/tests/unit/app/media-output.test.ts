import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import { advanceBy } from '../../support/app/clock-until.ts';
import { loopbackRig } from '../../support/app/loopback-env.ts';
import { outputRig as rig } from '../../support/app/output-env.ts';
import { NOMINAL_DELAY_S } from '../../../app/lib/stream/reply-loopback.ts';
import { SPEAK_FRAME_BYTES } from '../../../contract/index.ts';
import { openVoiceStream } from '../../../app/lib/stream/voice-stream.ts';
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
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

/** Every timer here (a deadline, a poll) runs on a manual clock, moved by `waitMs`: no test waits in real time. */
let clock: ManualClock | null = null;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(() => {
  clock?.restore();
  clock = null;
});
const waitMs = (ms: number): Promise<void> => advanceBy(clock as ManualClock, ms);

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
    await new Promise(resolve => setImmediate(resolve));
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
    await new Promise(resolve => setImmediate(resolve));
    expect(output?.context.destination).toBe(r.hardware);
    // A code only: the error's name, never its message.
    expect(codes).toEqual(['NotAllowedError']);
  });

  test('a failure that is not an Error is logged as "unknown"', async () => {
    const codes: string[] = [];
    const r = rig();
    r.element.play = () => Promise.reject('refused');
    createVoiceOutput(r.environment, code => codes.push(code))?.start();
    await new Promise(resolve => setImmediate(resolve));
    expect(codes).toEqual(['unknown']);
  });

  test('waking a paused element plays it again, and the sound goes back to the stream when it plays', async () => {
    const r = rig({ playFails: true });
    const output = createVoiceOutput(r.environment);
    output?.start();
    await new Promise(resolve => setImmediate(resolve));
    expect(output?.context.destination).toBe(r.hardware);
    r.failPlays(false);
    output?.ensurePlaying();
    await new Promise(resolve => setImmediate(resolve));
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
  const later = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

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
    expect(r.heardAt(output?.context.destination)).toBe(r.node);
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
    expect(r.heardAt(output?.context.destination)).toBe(r.node);
  });

  test('fallback: a pair that does not connect by the deadline leaves the start direct and says so by code', async () => {
    const codes: string[] = [];
    const { r, l, environment } = withLoopback({ autoConnect: false });
    const output = createVoiceOutput(environment, code => codes.push(code));
    output?.start();
    output?.reopen();
    await waitMs(80);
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

  test('a pair that connects in the same breath as a release is closed and never used', async () => {
    const { r, l, environment } = withLoopback({ autoConnect: false });
    const output = createVoiceOutput(environment);
    output?.start();
    output?.reopen();
    await later();
    // The connect resolves the attempt, and the release comes before the start sees it: cancelling a settled attempt does nothing.
    l.connect();
    output?.release();
    await later();
    expect(l.log.closed).toBe(2);
    expect(r.element.srcObject).toBe(r.stream);
  });

  test('a settings storage that refuses reads leaves the route direct, in the browser\u2019s own environment', async () => {
    const r = rig();
    const g = globalThis as unknown as Record<string, unknown>;
    const names = ['RTCPeerConnection', 'AudioContext', 'document', 'localStorage'];
    const saved = names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    let peers = 0;
    const put = (name: string, value: unknown): void => {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    };
    put('RTCPeerConnection', function Peer() {
      peers += 1;
    });
    put('AudioContext', function Context() {
      return r.environment.createContext();
    });
    put('document', { createElement: () => r.environment.createElement(), body: { append: () => undefined } });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('storage refused');
      },
    });
    try {
      forgetVoiceOutput();
      unlockVoiceOutput();
      await reopenVoiceOutput();
      expect(sharedOutputContext()).not.toBeNull();
      expect(peers).toBe(0);
      expect(r.element.srcObject).toBe(r.stream);
    } finally {
      forgetVoiceOutput();
      for (const [name, descriptor] of saved) {
        if (descriptor === undefined) delete g[name];
        else Object.defineProperty(globalThis, name, descriptor);
      }
    }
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
  const later = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  const wait = (ms: number): Promise<void> => waitMs(ms);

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
    expect(r.heardAt(output?.context.destination)).toBe(r.node);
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

describe('the route is settled at voice-mode start, so nothing is ever held (fix round 3)', () => {
  afterEach(() => forgetVoiceOutput());
  const later = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  const wait = (ms: number): Promise<void> => waitMs(ms);
  const clip = { engine: 'wasm' as const, decode: async () => new Float32Array(1_600), close: () => undefined };

  /** Loopback chosen. `hold` decides, per source the element is given, whether its `play()` answers now, is refused or waits for the test. */
  const startRig = (over: { deadlineMs?: number; restoreMs?: number; autoConnect?: boolean } = {}) => {
    const r = rig({ timestamp: { contextTime: 3.98, performanceTime: 1234.5 } });
    const l = loopbackRig({ autoConnect: over.autoConnect ?? true });
    const codes: string[] = [];
    const output = createVoiceOutput(
      {
        ...r.environment,
        route: () => 'loopback',
        createPeer: l.factory,
        connectDeadlineMs: over.deadlineMs ?? 500,
        restoreDeadlineMs: over.restoreMs ?? 500,
      },
      code => codes.push(code),
    );
    const answers: { remote?: () => void; direct?: () => void } = {};
    const direct = r.element.play;
    let stallDirect = false;
    let stallRemote = false;
    r.element.play = () =>
      r.element.srcObject === l.remote
        ? stallRemote
          ? new Promise<void>(resolve => {
              answers.remote = resolve;
            })
          : direct()
        : stallDirect
          ? new Promise<void>(resolve => {
              answers.direct = resolve;
            })
          : direct();
    return {
      r,
      l,
      codes,
      output,
      answers,
      stallRemote: (on = true) => (stallRemote = on),
      stallDirect: (on = true) => (stallDirect = on),
    };
  };
  const settled = (promise: Promise<void> | undefined): Promise<boolean> =>
    promise === undefined
      ? Promise.resolve(true)
      : Promise.race([promise.then(() => true), wait(15).then(() => false)]);

  test('the start waits for the route: pending until the remote stream PLAYS, then ready on the loopback with its delay in the clock', async () => {
    const x = startRig();
    x.stallRemote();
    x.output?.start();
    expect(x.output?.context.settling?.()).not.toBeNull();
    const ready = x.output?.reopen();
    await later();
    expect(x.r.element.srcObject).toBe(x.l.remote);
    expect(await settled(ready)).toBe(false); // the remote play() has not answered: not ready
    x.answers.remote?.();
    expect(await settled(ready)).toBe(true);
    expect(await settled(x.output?.context.settling?.() ?? undefined)).toBe(false); // the next stream waits for its own reopen
    expect(x.codes).toEqual([]);
    expect(x.output?.context.outputLatency).toBeCloseTo(0.02 + NOMINAL_DELAY_S, 6);
  });

  test('negotiation that never connects: ready only at the deadline, on Direct, saying why', async () => {
    const x = startRig({ autoConnect: false, deadlineMs: 40 });
    x.output?.start();
    const ready = x.output?.reopen();
    expect(await settled(ready)).toBe(false);
    await wait(60);
    expect(await settled(ready)).toBe(true);
    expect(x.codes).toEqual(['loopback-timeout']);
    expect(x.r.element.srcObject).toBe(x.r.stream);
    expect(await settled(x.output?.context.settling?.() ?? undefined)).toBe(false); // the next stream waits for its own reopen
  });

  test('a remote play() refused or never answered: Direct is restored and ITS play() is awaited before the start is ready', async () => {
    const x = startRig({ deadlineMs: 40 });
    x.stallRemote();
    x.stallDirect(false);
    x.output?.start();
    const ready = x.output?.reopen();
    await wait(70); // past the deadline: fell back
    expect(x.codes).toEqual(['loopback-fallback']);
    expect(x.r.element.srcObject).toBe(x.r.stream);
    expect(await settled(ready)).toBe(true);
    expect(x.l.log.closed).toBe(2);
    expect(x.output?.context.outputLatency).toBe(0.02);

    forgetVoiceOutput();
    const y = startRig({ deadlineMs: 40, restoreMs: 500 });
    y.r.playPolicy(source => (source === y.l.remote ? 'fail' : 'ok'));
    y.output?.start();
    const second = y.output?.reopen();
    expect(await settled(second)).toBe(true);
    expect(y.codes).toEqual(['loopback-fallback']);
    expect(y.r.element.srcObject).toBe(y.r.stream);
  });

  test('the restored Direct play() is awaited, bounded: a stalled one lets the start go on after the bound', async () => {
    const x = startRig({ deadlineMs: 30, restoreMs: 60 });
    x.stallRemote();
    x.stallDirect(); // no Direct play() ever answers
    x.output?.start();
    const ready = x.output?.reopen();
    await wait(45); // the deadline (30 ms) fired and Direct's play() is pending
    expect(x.codes).toEqual(['loopback-fallback']);
    expect(await settled(ready)).toBe(false);
    await wait(100); // the 60 ms bound has passed
    expect(await settled(ready)).toBe(true);
  });

  test('r3 finding 1 is impossible by construction: the stream sends nothing until the route has settled, so no reply is held while Direct resumes', async () => {
    const x = startRig({ deadlineMs: 30 });
    x.stallRemote();
    x.output?.start();
    const routing = x.output?.context.settling?.();
    expect(routing).not.toBeNull();
    const ready = x.output?.reopen();
    await later();
    // The player the stream reads it through reports the same pending route (voice-stream holds its lines on it).
    const player = createReplyPlayer(x.output?.context, async () => clip);
    expect(player.ready?.()).not.toBeNull();
    await wait(60); // the deadline passes: Direct again
    expect(await settled(ready)).toBe(true);
    expect(await settled(player.ready?.() ?? undefined)).toBe(false); // the next stream waits for its own reopen
    // And a reply after that plays like any Direct reply: scheduled at once, no await in the player.
    player.play([Uint8Array.of(1)], 1_600, 0);
    await later();
    expect(player.scheduled?.()).toBe(1);
  });

  test('r3 finding 2 is impossible by construction: the player holds nothing, so a live line is never "played" while its sound is still unscheduled', async () => {
    const x = startRig();
    x.output?.start();
    await x.output?.reopen();
    const player = createReplyPlayer(x.output?.context, async () => clip);
    player.play([Uint8Array.of(1)], 1_600, 0);
    player.play([Uint8Array.of(1)], 1_600, 0);
    await later();
    // Both chunks are queued at once, so the line's remaining time is real from the first moment and a cut has something to stop.
    expect(player.scheduled?.()).toBe(2);
    expect(player.remainingMs()).toBeGreaterThan(200);
    player.stop();
    expect(player.remainingMs()).toBe(0);
  });

  test('a stop or release while the start waits lets it go at once and closes the pair', async () => {
    const x = startRig({ autoConnect: false, deadlineMs: 400 });
    x.output?.start();
    const ready = x.output?.reopen();
    x.output?.release();
    expect(await settled(ready)).toBe(true);
    expect(x.l.log.closed).toBe(2);
    expect(await settled(x.output?.context.settling?.() ?? undefined)).toBe(false); // released: the next start waits for its own reopen
  });

  test('Direct (the default): no waiting at all — start makes no pending route, reopen returns nothing to wait for', () => {
    const r = rig();
    const output = createVoiceOutput(r.environment);
    output?.start();
    expect(output?.context.settling?.()).toBeNull();
    expect(output?.reopen()).toBeUndefined();
    expect(output?.context.settling?.()).toBeNull();
    const chosen = rig();
    const both = createVoiceOutput({ ...chosen.environment, route: () => 'direct', createPeer: loopbackRig().factory });
    both?.start();
    expect(both?.reopen()).toBeUndefined();
    expect(both?.context.settling?.()).toBeNull();
  });

  test('mid-session loss: the element goes back to Direct at once and the sound already scheduled keeps sounding on the node it was always on', async () => {
    const x = startRig();
    x.output?.start();
    await x.output?.reopen();
    expect(x.r.element.srcObject).toBe(x.l.remote);
    const player = createReplyPlayer(x.output?.context, async () => clip);
    player.play([Uint8Array.of(1)], 1_600, 0);
    await later();
    expect(player.scheduled?.()).toBe(1);
    const wired = [...x.r.log.connected];
    // One output gain on the way to the node: the source feeds the gain, the gain feeds the node.
    expect(wired).toEqual([x.r.node, x.r.gains[0]]);
    const plays = x.r.log.plays;
    x.l.peers[1]?.state('failed'); // the receiving end alone
    await later();
    expect(x.codes).toEqual(['loopback-lost']);
    expect(x.r.element.srcObject).toBe(x.r.stream);
    expect(x.r.log.plays).toBe(plays + 1);
    // Nothing was re-wired, so nothing is left on a dead node: the queued source still feeds the node the element plays again.
    expect(x.r.log.connected.filter(to => to === x.r.gains[0])).toEqual([x.r.gains[0]]); // the source was wired once, never again
    expect(x.r.heardAt(x.output?.context.destination)).toBe(x.r.node);
    expect(player.remainingMs()).toBeGreaterThan(0);
    // A reply after the loss plays as on Direct.
    player.play([Uint8Array.of(1)], 1_600, 1);
    await later();
    expect(player.scheduled?.()).toBe(2);
    expect(x.output?.context.outputLatency).toBe(0.02);
  });
});

describe('every route change is an attempt with its own readiness (fix round 4)', () => {
  afterEach(() => forgetVoiceOutput());
  const later = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  const wait = (ms: number): Promise<void> => waitMs(ms);
  const clip = { engine: 'wasm' as const, decode: async () => new Float32Array(640), close: () => undefined };
  const settled = (promise: Promise<void> | undefined): Promise<boolean> =>
    promise === undefined
      ? Promise.resolve(true)
      : Promise.race([promise.then(() => true), wait(15).then(() => false)]);

  const startRig = (over: { deadlineMs?: number; restoreMs?: number } = {}) => {
    const r = rig();
    const l = loopbackRig();
    const codes: string[] = [];
    const output = createVoiceOutput(
      {
        ...r.environment,
        route: () => 'loopback',
        createPeer: l.factory,
        connectDeadlineMs: over.deadlineMs ?? 500,
        restoreDeadlineMs: over.restoreMs ?? 500,
      },
      code => codes.push(code),
    );
    const answers: { remote?: () => void; direct?: () => void } = {};
    const direct = r.element.play;
    let stallDirect = false;
    let stallRemote = false;
    r.element.play = () =>
      r.element.srcObject === l.remote
        ? stallRemote
          ? new Promise<void>(resolve => {
              answers.remote = resolve;
            })
          : direct()
        : stallDirect
          ? new Promise<void>(resolve => {
              answers.direct = resolve;
            })
          : direct();
    return {
      r,
      l,
      codes,
      output,
      answers,
      stallRemote: (on = true) => (stallRemote = on),
      stallDirect: (on = true) => (stallDirect = on),
    };
  };

  test('finding 1 (option b): a stream that opens after a settled route waits for ITS OWN reopen, so no line is sent into the pending remote play', async () => {
    const x = startRig();
    x.output?.start();
    await x.output?.reopen(); // stream 1: settled on the loopback
    const player = createReplyPlayer(x.output?.context, async () => clip);
    // Stream 2 (a reconnect or a link-class switch in the same voice session) opens: the stream reads ready() BEFORE its mic reopens.
    const routing = player.ready?.();
    expect(routing).not.toBeNull();
    expect(routing).not.toBeUndefined();
    x.stallRemote();
    // Its microphone is live: the reopen starts a new attempt, whose remote play() is pending.
    const reopened = x.output?.reopen();
    await later();
    expect(await settled(routing ?? undefined)).toBe(false); // lines are still waiting
    expect(await settled(reopened)).toBe(false);
    x.answers.remote?.();
    expect(await settled(routing ?? undefined)).toBe(true); // released by that attempt, and only then
    expect(await settled(reopened)).toBe(true);
  });

  test('finding 1: through the real stream, lines wait for the reopen the new microphone makes, and are sent only once its route settled', async () => {
    const x = startRig();
    x.output?.start();
    await x.output?.reopen();
    x.stallRemote();
    const player = createReplyPlayer(x.output?.context, async () => clip);
    const sent: (string | Uint8Array)[] = [];
    let listeners!: PluginSocketListeners;
    const client = {
      socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
        listeners = given;
        return { send: (frame: string | Uint8Array) => void sent.push(frame), close: () => undefined };
      },
    };
    let micRouting: Promise<void> | undefined;
    const handle = openVoiceStream(
      client,
      { t: 'start', v: 2, codec: 'opus', class: 'clean', purpose: 'test', reply: 'machine' },
      {
        start: async () => {
          await later(); // getUserMedia
          micRouting = x.output?.reopen();
          await micRouting;
        },
        setMuted: () => undefined,
        stop: () => undefined,
      },
      { onSnapshot: () => undefined, onWords: () => undefined, onEnded: () => undefined, onMicFailed: () => undefined },
      { player },
    );
    const speaks = (): number =>
      sent.filter(frame => typeof frame === 'string' && frame.length === SPEAK_FRAME_BYTES).length;
    handle.speak('Adopted line.');
    listeners.onOpen?.();
    await wait(20); // the mic's reopen has run and its remote play() is pending
    expect(micRouting).toBeDefined();
    expect(speaks()).toBe(0);
    x.answers.remote?.();
    await wait(20);
    expect(speaks()).toBe(1);
  });

  test('finding 2: an old attempt’s Direct restore can never resolve a newer attempt’s readiness', async () => {
    const x = startRig({ restoreMs: 400 });
    x.output?.start();
    await x.output?.reopen(); // stream 1 settled on the loopback
    x.stallDirect();
    x.l.peers[1]?.state('failed'); // peer lost: Direct restore begins, its play() pending
    await later();
    expect(x.codes).toEqual(['loopback-lost']);
    // Stream 2 opens and reopens within the same voice session, with its remote play() pending.
    const routing = x.output?.context.settling?.();
    x.stallRemote();
    x.stallDirect(false);
    const reopened = x.output?.reopen();
    await later();
    x.answers.direct?.(); // the OLD restore's Direct play() now resolves
    await later();
    expect(await settled(routing ?? undefined)).toBe(false);
    expect(await settled(reopened)).toBe(false);
    x.answers.remote?.();
    expect(await settled(routing ?? undefined)).toBe(true);
    expect(await settled(reopened)).toBe(true);
  });

  test('finding 3: a Direct restore that stalls past its deadline routes scheduled sound straight to the hardware, and logs it', async () => {
    const x = startRig({ restoreMs: 40 });
    x.output?.start();
    await x.output?.reopen();
    const player = createReplyPlayer(x.output?.context, async () => clip);
    x.stallDirect();
    x.l.peers[0]?.state('failed'); // peer lost mid-reply, Direct play() never answers
    await later();
    expect(x.r.heardAt(x.output?.context.destination)).toBe(x.r.node); // within the restore window: still the node
    await wait(80);
    expect(x.codes).toEqual(['loopback-lost', 'loopback-restore-stalled']);
    expect(x.r.heardAt(x.output?.context.destination)).toBe(x.r.hardware);
    player.play([Uint8Array.of(1)], 640, 0);
    await later();
    expect(x.r.heardAt(x.r.log.connected.at(-1))).toBe(x.r.hardware);
    // Late, Direct's play() answers: the latch holds for the rest of the session.
    x.answers.direct?.();
    await later();
    expect(x.r.heardAt(x.output?.context.destination)).toBe(x.r.hardware);
    // A new voice-mode session starts clean.
    x.output?.release();
    x.output?.start();
    await x.output?.reopen();
    expect(x.r.heardAt(x.output?.context.destination)).toBe(x.r.node);
  });

  test.each([0, 1])(
    'round 5: audio already scheduled when peer %i fails moves to the hardware with the node at the stalled-restore deadline',
    async peer => {
      const x = startRig({ restoreMs: 40 });
      x.output?.start();
      await x.output?.reopen();
      const player = createReplyPlayer(x.output?.context, async () => clip);
      player.play([Uint8Array.of(1)], 640, 0); // scheduled on the established loopback route
      await later();
      const source = x.r.log.connected.at(-1);
      expect(x.r.heardAt(source)).toBe(x.r.node);
      x.stallDirect();
      x.l.peers[peer]?.state('failed');
      await later();
      expect(x.r.heardAt(source)).toBe(x.r.node); // inside the restore window: still the element's stream
      await wait(80);
      expect(x.codes).toEqual(['loopback-lost', 'loopback-restore-stalled']);
      expect(x.r.heardAt(source)).toBe(x.r.hardware); // the SAME source, no re-wiring: its remaining audio is heard
      expect(x.r.log.connected.filter(to => to === source)).toEqual([source]); // the source was wired once, never again
    },
  );

  test('round 5: a reconnect after the hardware fallback adds no loopback delay while replies still go to the hardware', async () => {
    const x = startRig({ restoreMs: 20 });
    x.output?.start();
    await x.output?.reopen();
    expect(x.output?.context.outputLatency).toBeCloseTo(0.02 + NOMINAL_DELAY_S, 6);
    x.stallDirect();
    x.l.peers[0]?.state('failed');
    await wait(60);
    expect(x.codes).toEqual(['loopback-lost', 'loopback-restore-stalled']);
    expect(x.output?.context.outputLatency).toBe(0.02);
    // The same voice session reconnects: the loopback comes up and plays, but the reply sound is still on the hardware.
    x.stallDirect(false);
    await x.output?.reopen();
    expect(x.r.element.srcObject).toBe(x.l.remote);
    expect(x.r.heardAt(x.output?.context.destination)).toBe(x.r.hardware);
    expect(x.output?.context.outputLatency).toBe(0.02);
    expect(x.output?.context.replyLagS).toBe(0);
    // A new voice-mode session starts clean: the loopback and its delay are back together.
    x.output?.release();
    x.output?.start();
    await x.output?.reopen();
    expect(x.r.heardAt(x.output?.context.destination)).toBe(x.r.node);
    expect(x.output?.context.outputLatency).toBeCloseTo(0.02 + NOMINAL_DELAY_S, 6);
  });

  test('finding 3: Direct (OFF) is untouched: a stalled play never moves the sound off the node and nothing is logged', async () => {
    const r = rig();
    const codes: string[] = [];
    const output = createVoiceOutput({ ...r.environment, restoreDeadlineMs: 10 }, code => codes.push(code));
    r.playPolicy(() => 'hang');
    output?.start();
    output?.reopen();
    await wait(40);
    expect(codes).toEqual([]);
    expect(output?.context.destination).toBe(r.node);
    // Direct keeps the graph it always had: no output gain is made.
    expect(r.gains).toEqual([]);
  });
});
