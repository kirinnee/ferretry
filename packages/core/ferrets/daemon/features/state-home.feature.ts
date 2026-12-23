import type { FerretId } from '../../contract/index.ts';
import type { LaunchGuard, SessionStore } from '../lib/ferrets/launch-steps.ts';
import { QUESTION_ASKED_FILE } from '../lib/ferrets/session-stores/pane-files.ts';
import { parseSessionId } from '../lib/session-id.ts';
import type { FerretsContext, FerretsFeature } from './types.ts';

/** Which Ferretry home the ferret belongs to: where the client in its shell finds this daemon, and no other one on the machine. */
export const STATE_HOME_VARIABLE = 'FY_HOME';

export const HOME_UNNAMED = 'the ferret was not started: the Ferretry home it belongs to could not be named';

export interface StateHomePorts {
  readonly ownFile: (ferret: FerretId) => string;
  readonly homeHolding: (path: string) => Promise<string | undefined>;
}

/**
 * The home this ferret belongs to, for EVERY harness. A daemon starts the harness itself, not the wrapper a person runs, so without
 * this no pane was told: its client looked in the default home (or asked the well-known port), and Claude Code's report hooks, which
 * need it, said nothing. The kernel names it, from the ferret's own folder.
 */
export function stateHomeStore(ports: StateHomePorts): SessionStore {
  return {
    id: 'state-home',
    variable: STATE_HOME_VARIABLE,
    locate: async ferret => await ports.homeHolding(ports.ownFile(ferret)),
  };
}

/** A launch goes on without the other pane variables; without this one the pane's client would ask another daemon, so it is refused. */
export function stateHomeGuard(ports: StateHomePorts): LaunchGuard {
  return {
    id: 'state-home',
    beforePane: async ({ record }) => {
      try {
        await ports.homeHolding(ports.ownFile(record.id));
        return { allow: true };
      } catch {
        return { allow: false, code: 'failed', reason: HOME_UNNAMED };
      }
    },
  };
}

function register(f: FerretsContext) {
  const { sessionFiles, launch, kernel } = f;
  const ports: StateHomePorts = {
    ownFile: ferret => {
      const file = sessionFiles.root(parseSessionId(ferret)).resolve(QUESTION_ASKED_FILE);
      if (!file.ok) throw new Error('the folder of this ferret could not be named');
      return file.value;
    },
    homeHolding: async path => await kernel.paths.stateHomeHolding(path),
  };
  launch.paneVariable(stateHomeStore(ports));
  launch.guard(stateHomeGuard(ports));
  return undefined;
}

export default { id: 'state-home', register } satisfies FerretsFeature;
