import { stateHomeStore } from '../lib/ferrets/session-stores/state-home.ts';
import { parseSessionId } from '../lib/session-id.ts';
import type { FerretsContext, FerretsFeature } from './types.ts';

/** Every pane is told which daemon is its own (`FY_HOME`): `fy` and the harness's report hooks find it by that. */
function register(f: FerretsContext) {
  const { kernel, launch, log, sessionFiles } = f;
  launch.paneVariable(
    stateHomeStore({
      root: ferret => sessionFiles.root(parseSessionId(ferret)),
      homeHolding: async path => await kernel.paths.stateHomeHolding(path),
      unnamed: ferret => log.warn('the state home could not be named: this ferret starts without FY_HOME', { ferret }),
    }),
  );
  return undefined;
}

export default { id: 'state-home', register } satisfies FerretsFeature;
