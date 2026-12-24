/**
 * The home of the daemon that starts the ferret, handed to its pane as `FY_HOME`. Without it a plain `fy` in the pane looks
 * for a daemon in `~/.ferretry` (another daemon, or none), and the report hooks of the harnesses, which dial the daemon's own
 * socket under this home, end without a word. A launch builds the pane's environment from nothing, so the daemon's own
 * variable never arrives by itself.
 */
import type { RootHandle } from '@ferretry/kernel/contract';
import type { FerretId } from '../../../../contract/index.ts';
import type { SessionStore } from '../launch-steps.ts';

export interface StateHomeNeeds {
  /** The ferret's own `sessions` handle: a folder that is always inside the home. */
  readonly root: (ferret: FerretId) => Pick<RootHandle, 'resolve'>;
  /** The kernel's fence: the home a folder is in, spelled as the daemon spells it. */
  readonly homeHolding: (path: string) => Promise<string | undefined>;
  /** Told when the home could not be named: the ferret starts without it, and that must not be silent. */
  readonly unnamed: (ferret: FerretId) => void;
}

/** A store runs after every launch part, so a project's shell that exports another home cannot send the ferret there. */
export function stateHomeStore(needs: StateHomeNeeds): SessionStore {
  const named = async (ferret: FerretId): Promise<string | undefined> => {
    const own = needs.root(ferret).resolve('.');
    return own.ok ? await needs.homeHolding(own.value) : undefined;
  };
  return {
    id: 'state-home',
    variable: 'FY_HOME',
    locate: async ferret => {
      const home = await named(ferret).catch(() => undefined);
      if (home === undefined) needs.unnamed(ferret);
      return home;
    },
  };
}
