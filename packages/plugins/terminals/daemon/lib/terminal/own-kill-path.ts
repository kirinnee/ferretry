/**
 * Ferretry's own `pkill` and `killall` for what a ferret OPENS (docs/ferret-limits.md, "pkill and killall"). Ferrets owns the
 * two files and says where they are (`FerretsApi.ownKillFolder`); Terminals only puts that folder first on the `PATH` of a
 * terminal or job an AGENT opened, never of the person's own, and never spells the folder itself.
 */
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
}

/** `PATH` composed as a pane's is: ours first, then the `PATH` the open already carries (`terminals.yaml`'s), else the daemon's. */
export function composePath(folder: string, environment: Env, daemonPath: string | undefined): string {
  const known = environment.PATH ?? daemonPath;
  const base = known === undefined || known === '' ? '/usr/local/bin:/usr/bin:/bin' : known;
  return [folder, ...base.split(':').filter(part => part !== '' && part !== folder)].join(':');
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
    into: (folder, environment) =>
      folder === undefined ? environment : { ...environment, PATH: composePath(folder, environment, daemonPath()) },
  };
}

/** What a runtime holds when nothing is bound (a unit fixture): no folder, nothing changed. */
export const NO_OWN_KILL: OwnKillPath = { ask: async () => undefined, into: (_folder, environment) => environment };
