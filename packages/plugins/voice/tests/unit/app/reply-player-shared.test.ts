import { afterEach, describe, expect, test } from 'bun:test';
import { UNIT_SAMPLES, framesFor } from '../../../contract/index.ts';
import { forgetVoiceOutput, unlockVoiceOutput } from '../../../app/lib/stream/media-output.ts';
import type { PacketDecoder } from '../../../app/lib/stream/opus-decoder.ts';
import { createReplyPlayer } from '../../../app/lib/stream/reply-player.ts';
import { outputRig } from '../../support/app/output-env.ts';

/** V-11 (B-5): a reply player made without a context of its own sounds through the page's ONE output (the `<audio>` element). */

afterEach(forgetVoiceOutput);

const open = async (): Promise<PacketDecoder> => ({
  engine: 'wasm',
  decode: async () => new Float32Array(UNIT_SAMPLES).fill(0.25),
  close: () => undefined,
});
const flush = async (): Promise<void> => {
  for (let round = 0; round < 6; round += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('the reply player on the shared output', () => {
  test('its sound is connected to the stream node, not to the hardware', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    const player = createReplyPlayer(undefined, open);
    player.play(
      Array.from({ length: framesFor(640) }, () => Uint8Array.of(1)),
      640,
      0,
    );
    await flush();
    expect(r.log.connected).toEqual([r.node]);
    player.close();
  });

  test('closing it does not close the context the earcons still use', async () => {
    const r = outputRig();
    unlockVoiceOutput(r.environment);
    const player = createReplyPlayer(undefined, open);
    player.close();
    await flush();
    expect(r.log.closes).toBe(0);
  });
});
