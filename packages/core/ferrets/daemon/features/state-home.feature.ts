import type { FerretId } from '../../contract/index.ts';
import type { SessionStore } from '../lib/ferrets/launch-steps.ts';
import { QUESTION_ASKED_FILE } from '../lib/ferrets/session-stores/pane-files.ts';
import { parseSessionId } from '../lib/session-id.ts';
import type { FerretsContext, FerretsFeature } from './types.ts';

/** Which Ferretry home the ferret belongs to: where the client in its shell finds this daemon, and no other one on the machine. */
export const STATE_HOME_VARIABLE = 'FY_HOME';

/**
 * The home this ferret belongs to, for EVERY harness: a runtime wrapper names it for Claude Code and Codex, and a tool that runs
 * without a wrapper was told nothing, so its client looked in the default home. The kernel names it, from the ferret's own folder.
 */
export function stateHomeStore(ports: {
  readonly ownFile: (ferret: FerretId) => string;
  readonly homeHolding: (path: string) => Promise<string | undefined>;
}): SessionStore {
  return {
    id: 'state-home',
    variable: STATE_HOME_VARIABLE,
    locate: async ferret => await ports.homeHolding(ports.ownFile(ferret)),
  };
}

function register(f: FerretsContext) {
  const { sessionFiles, launch, kernel } = f;
  launch.paneVariable(
    stateHomeStore({
      ownFile: ferret => {
        const file = sessionFiles.root(parseSessionId(ferret)).resolve(QUESTION_ASKED_FILE);
        if (!file.ok) throw new Error('the folder of this ferret could not be named');
        return file.value;
      },
      homeHolding: async path => await kernel.paths.stateHomeHolding(path),
    }),
  );
  return undefined;
}

export default { id: 'state-home', register } satisfies FerretsFeature;
