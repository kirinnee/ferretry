// Realworld, manual: the voice rig (see README.md). The rig needs ~1.7 GB of models and a real Chrome, so it runs only when asked: FY_VOICE_RIG=1.
import { describe, expect, test } from 'bun:test';
import { main, selfCheck } from './run.ts';

describe('the voice rig', () => {
  // The pure arithmetic (percentiles, the utterance finder, the row derivation on a made-up session): always cheap.
  test('its arithmetic holds on a made-up session', () => {
    expect(() => selfCheck()).not.toThrow();
  });

  // The measurement itself: `FY_VOICE_RIG=1 bun test <this file>` (variables in README.md). Never in CI.
  test.skipIf(process.env.FY_VOICE_RIG !== '1')(
    'measures rows voice-1…voice-8 and writes results.md',
    async () => {
      await main();
    },
    7_200_000,
  );
});
