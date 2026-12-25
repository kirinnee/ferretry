/**
 * Ferretry's own `pkill` and `killall` for what a ferret OPENS (docs/ferret-limits.md, "pkill and killall"). Ferrets owns the
 * two files and says where they are (`FerretsApi.ownKillFolder`); Terminals only puts that folder first on the `PATH` of a
 * terminal or job an AGENT opened, never of the person's own, and never spells the folder itself.
 */
import { ownKillFunctionVariables } from '@ferretry/core-ferrets/contract';

type Env = Readonly<Record<string, string>>;

/**
 * Two steps, so the marked secrets stay the LAST thing waited on before tmux is asked: `ask` first (Ferrets makes sure the files
 * are there), then `into` once the open's environment is built. Neither refuses an open.
 */
export interface OwnKillPath {
  /** The folder, or `undefined` (said once in the log) when there is none or Ferrets could not make sure of the files. */
  readonly ask: () => Promise<string | undefined>;
  /** The environment with the folder first on `PATH`; unchanged for no folder. */
  readonly into: (folder: string | undefined, environment: Env) => Env;
  /** The two functions bash reads (`BASH_FUNC_pkill%%`, `BASH_FUNC_killall%%`) for the folder, from Ferrets' one spelling; empty for no folder. */
  readonly functions: (folder: string | undefined) => Env;
}

const nonBlank = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === '' ? undefined : value;

/**
 * `PATH` composed as a pane's is: ours first, then the `PATH` the open already carries (`terminals.yaml`'s), else the daemon's.
 * `undefined` when neither gives one (nothing, empty or blank): ours is never put before a bare system `PATH` the open did not have.
 */
export function composePath(folder: string, environment: Env, daemonPath: string | undefined): string | undefined {
  const known = nonBlank(environment.PATH) ?? nonBlank(daemonPath);
  if (known === undefined) return undefined;
  return [folder, ...known.split(':').filter(part => part !== '' && part !== folder)].join(':');
}

export function ownKillPath(
  ask: () => Promise<string | undefined>,
  daemonPath: () => string | undefined,
  warn: (message: string) => void,
): OwnKillPath {
  return {
    ask: async () => {
      try {
        const folder = await ask();
        if (folder === undefined)
          warn("an agent's terminal opened without Ferretry's pkill and killall (Ferrets has no folder for them)");
        return folder;
      } catch {
        warn("an agent's terminal opened without Ferretry's pkill and killall (Ferrets could not make sure of them)");
        return undefined;
      }
    },
    into: (folder, environment) => {
      if (folder === undefined) return environment;
      let daemon: string | undefined;
      try {
        daemon = daemonPath();
      } catch {
        daemon = undefined; // a daemon that cannot say its PATH never fails an open
      }
      const path = composePath(folder, environment, daemon);
      if (path === undefined) {
        warn(
          "an agent's terminal or job opened without Ferretry's pkill and killall first on PATH (the daemon's own PATH cannot be read)",
        );
        return environment;
      }
      return { ...environment, PATH: path };
    },
    functions: folder => (folder === undefined ? {} : ownKillFunctionVariables(folder)),
  };
}

/** What a runtime holds when nothing is bound (a unit fixture): no folder, nothing changed. */
export const NO_OWN_KILL: OwnKillPath = {
  ask: async () => undefined,
  into: (_folder, environment) => environment,
  functions: () => ({}),
};
