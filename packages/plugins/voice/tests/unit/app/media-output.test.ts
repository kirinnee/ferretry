import { describe, expect, test } from 'bun:test';
import { outputRig as rig } from '../../support/app/output-env.ts';
import {
  createVoiceOutput,
  forgetVoiceOutput,
  releaseVoiceOutput,
  sharedOutputContext,
  unlockVoiceOutput,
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
    await context?.close();
    expect(r.log).toMatchObject({ resumes: 1, closes: 1 });
  });

  test('start resumes the context and plays the element; a refused play is not an error', async () => {
    const r = rig({ playFails: true });
    const output = createVoiceOutput(r.environment);
    output?.start();
    await Promise.resolve();
    expect(r.log).toMatchObject({ resumes: 1, plays: 1 });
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
    releaseVoiceOutput();
    expect(r.log.pauses).toBe(1);
    forgetVoiceOutput();
    expect(sharedOutputContext()).toBeNull();
    // Nothing shared: release is a no-op.
    releaseVoiceOutput();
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
