import { afterEach, describe, expect, test } from 'bun:test';
import { outputRig as rig } from '../../support/app/output-env.ts';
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
