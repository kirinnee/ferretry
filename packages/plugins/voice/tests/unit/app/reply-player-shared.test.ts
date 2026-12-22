import { afterEach, describe, expect, test } from 'bun:test';
import { UNIT_SAMPLES, framesFor } from '../../../contract/index.ts';
import {
  forgetVoiceOutput,
  holdVoiceOutput,
  sharedOutputContext,
  unlockVoiceOutput,
} from '../../../app/lib/stream/media-output.ts';
import type { PacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { createReplyPlayer, createVoiceModePlayer } from '../../../app/lib/stream/reply-player.ts';
import { outputRig } from '../../support/app/output-env.ts';
import { nextTurn } from '../../support/turns.ts';

/**
 * V-11 (B-5): only a player made FOR VOICE MODE sounds through the page's ONE output (the `<audio>` element). A plain
 * `createReplyPlayer()` (Settings › Voice › Hear it) keeps its own context, so it never writes into a paused element.
 */

afterEach(forgetVoiceOutput);

const open = async (): Promise<PacketDecoder> => ({
  engine: 'wasm',
  decode: async () => new Float32Array(UNIT_SAMPLES).fill(0.25),
  close: () => undefined,
});
const flush = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await nextTurn();
};
const unit = () => Array.from({ length: framesFor(640) }, () => Uint8Array.of(1));

describe('the reply player on the shared output', () => {
  test('a voice-mode player connects its sound to the stream node, not to the hardware', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    const player = createVoiceModePlayer(open);
    player.play(unit(), 640, 0);
    await flush();
    expect(r.log.connected).toEqual([r.node]);
    player.close();
  });

  test('closing it does not close the context the earcons still use', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    const player = createVoiceModePlayer(open);
    player.close();
    await flush();
    expect(r.log.closes).toBe(0);
  });

  test('a voice-mode player with no output made (no audio) falls back to its own context', async () => {
    forgetVoiceOutput();
    expect(sharedOutputContext()).toBeNull();
    const real = (globalThis as { AudioContext?: unknown }).AudioContext;
    const r = outputRig();
    (globalThis as { AudioContext?: unknown }).AudioContext = function () {
      return r.environment.createContext();
    };
    try {
      const player = createVoiceModePlayer(open);
      player.play(unit(), 640, 0);
      await flush();
      expect(r.log.connected).toEqual([r.hardware]); // its own context's destination, never the stream node
      expect(r.log.contexts).toBe(1);
      player.close();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = real;
    }
  });

  test('H1: a default player after voice mode ended does NOT use the paused stream node (Settings › Hear it)', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    holdVoiceOutput()(); // voice mode ended: the element is paused
    expect(r.log.pauses).toBe(1);
    const real = (globalThis as { AudioContext?: unknown }).AudioContext;
    const own = outputRig();
    (globalThis as { AudioContext?: unknown }).AudioContext = function () {
      return own.environment.createContext();
    };
    try {
      const player = createReplyPlayer(undefined, open);
      player.play(unit(), 640, 0);
      await flush();
      // It sounded through a context of its own, and nothing reached the shared node.
      expect(r.log.connected).toEqual([]);
      expect(own.log.contexts).toBe(1);
      player.close();
      await flush();
      expect(own.log.closes).toBe(1);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = real;
    }
  });

  test('pausing a voice-mode player suspends the page output, and sound that arrives meanwhile does not wake it (N1)', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    await flush();
    r.element.pause(); // the OS paused it: a new reply would normally play it again
    const player = createVoiceModePlayer(open);
    player.pause?.();
    expect(r.log.suspends).toBe(1);
    const plays = r.log.plays;
    player.play(unit(), 640, 0);
    expect(r.log.plays).toBe(plays);
    player.resume?.();
    player.play(unit(), 640, 0);
    expect(r.log.plays).toBe(plays + 1);
    player.close();
  });

  test('each reply a voice-mode player starts plays a paused element again (H2)', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    await flush();
    r.element.pause(); // the OS paused it
    const player = createVoiceModePlayer(open);
    player.play(unit(), 640, 0);
    expect(r.log.plays).toBe(2);
    player.close();
  });
});
