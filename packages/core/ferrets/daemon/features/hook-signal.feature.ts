import { FerretSignal } from '../../contract/index.ts';
import { HookSignalLimiter } from '../lib/hook-signal/limiter.ts';
import { hookSignalRoutes } from '../lib/runtime/mounts/hook-signal.ts';
import { callerFerret } from './caller.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * A harness's own hook reports about its ferret (Claude's `Stop`, `Notification`, `PreCompact`; Codex's next): a fact the
 * daemon turns into the `ferret.signal` hook, which Warden hears to sweep at once. Nothing is stored here: the report is
 * only worth acting on now, and the journal and the transcript already hold what happened.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, hooks, registry } = f;
  const limiter = new HookSignalLimiter();
  return {
    routes: hookSignalRoutes({
      ferretOf: callerFerret,
      knows: ferret => registry.get(ferret) !== undefined,
      admit: ferret => limiter.admit(ferret, kernel.clock.nowMs()),
      report: (ferret, kind) => hooks.observe(FerretSignal, { ferret, kind, at: kernel.clock.now() }),
    }),
  };
}

export default { id: 'hook-signal', register } satisfies FerretsFeature;
