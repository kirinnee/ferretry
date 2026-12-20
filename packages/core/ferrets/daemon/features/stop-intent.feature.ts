import { FerretStopIntent } from '../../contract/index.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * Says WHY a ferret's pane is being let go (`ferret.stop_intent`: a real stop, a move's or restart's replacement, or a
 * settle over a pane already gone) and which launch it is of, at the same moment `ferret.stopping` says it is. The Warden's
 * stop check acts only on a real stop of a known launch. It adds no route; the lifecycle service tells this feature.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { hooks, service } = f;
  service.stopListeners.add((ferret, intent, launch) =>
    hooks.observe(FerretStopIntent, { ferret, intent, ...(launch === undefined ? {} : { launch }) }),
  );
  return undefined;
}

export default { id: 'stop-intent', register } satisfies FerretsFeature;
