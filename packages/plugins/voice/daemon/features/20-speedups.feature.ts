import { StateSpeedupTestLedger } from '../adapters/state-speedup-test-ledger.ts';
import { JevProbe } from '../lib/speedups/jev-probe.ts';
import { SpeedupsService } from '../lib/speedups/service.ts';
import { speedupRoutes } from '../routes/speedups.ts';
import type { VoiceFeature } from './types.ts';

/** THE SPEED-UP KEYS: whether each optional provider key is set, and a Test that spends one on the operator's account. */
export default {
  id: 'speedups',
  register: f => {
    const { kernel, vault } = f;
    const speedups = new SpeedupsService({
      authorizer: f.authorizer,
      secrets: { list: async () => await vault.names() },
      ledger: new StateSpeedupTestLedger(kernel.state),
      clock: { monotonicMs: f.stopwatch.monotonicMs, now: () => kernel.clock.now() },
      guard: new JevProbe(f.authorizer),
    });
    return {
      routes: speedupRoutes(speedups),
      port: {
        speedups: async () => await speedups.view(),
        testSpeedup: async provider => await speedups.test(provider),
      },
    };
  },
} satisfies VoiceFeature;
