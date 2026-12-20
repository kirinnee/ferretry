/**
 * RUNNING A FERRET ON A LINKED MACHINE, AS THE KERNEL DOES IT (FT-24 part b). The Tail host asks by names; here consent is
 * read again, a private home is made, the harness's half builds the launch into it and the tmux half starts it in the
 * folder this machine resolved itself. A home holds the instructions: when its ferret is gone, only the conversation
 * stays in it.
 */
import type { LinkedFerrets, LinkedStart } from '../../../contract/bus/index.ts';
import type { LinkAllowedFolder, LinkedLaunchHalf, LinkedPanes, LinkedStarted } from '../../../contract/host-link.ts';

/** The longest a unix socket's path may be on the systems this runs on. */
export const SOCKET_PATH_MAX = 100;

/** What a pane gets of the linked machine's environment, and nothing else. No key, proxy, agent socket or `FY_` name. */
const PANE_VARIABLES = ['HOME', 'PATH', 'LANG', 'TERM', 'SHELL', 'USER', 'LOGNAME', 'TMPDIR'] as const;

export function paneEnvironment(host: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const names = [...PANE_VARIABLES, ...Object.keys(host).filter(name => /^LC_[A-Z_]+$/u.test(name))];
  return Object.fromEntries(
    names.flatMap(name => {
      const value = host[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/** A sentence when the private tmux socket could not be bound there, else nothing. */
export const socketRefusal = (socketPath: string): string | undefined =>
  Buffer.byteLength(socketPath) <= SOCKET_PATH_MAX
    ? undefined
    : `The path of this host's state folder is too long for its terminal socket (${String(SOCKET_PATH_MAX)} bytes at most). Use a shorter Ferretry home.`;

/** The ferrets' private homes, each named by its ferret. */
export interface LinkedHomes {
  /** This ferret's `0700` folder, holding nothing but what `keep` names from an earlier launch. */
  readonly make: (ferret: string, keep: readonly string[]) => Promise<string>;
  readonly write: (home: string, name: string, text: string) => Promise<void>;
  /** Removes everything in this ferret's folder that `keep` does not name. */
  readonly clear: (ferret: string, keep: readonly string[]) => Promise<void>;
  /** The ferrets that have a home. */
  readonly list: () => Promise<readonly string[]>;
}

export interface LinkedFerretsPorts {
  /** Consent, read now. */
  readonly folder: (name: string) => Promise<LinkAllowedFolder | { readonly refused: string }>;
  readonly launches: readonly LinkedLaunchHalf[];
  readonly panes: LinkedPanes;
  readonly homes: LinkedHomes;
  readonly which: (program: string) => string | undefined;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly say: (line: string) => void;
}

export interface LinkedRunning extends LinkedFerrets {
  /** At the host's start: homes of ferrets that no longer run are removed. */
  readonly sweep: () => Promise<void>;
}

export function createLinkedFerrets(ports: LinkedFerretsPorts): LinkedRunning {
  const kept = ports.launches.flatMap(half => half.keeps);
  /** Clearing is extra: a failure is said, and the next start of the host tries again. */
  const clear = async (ferret: string): Promise<void> => {
    await ports.homes.clear(ferret, kept).catch(() => ports.say(`the home of ferret ${ferret} could not be cleared`));
  };

  /** Consent once more, here, where the path comes from: the folder, the harness and whether unattended ones are allowed. */
  const allowed = async (asked: LinkedStart): Promise<LinkAllowedFolder | { readonly failed: string }> => {
    const folder = await ports.folder(asked.folder.name);
    if ('refused' in folder) return { failed: folder.refused };
    if (folder.identity !== asked.folder.identity) return { failed: `another folder is at ${asked.folder.name} now` };
    if (!folder.harness.includes(asked.harness))
      return { failed: `${asked.folder.name} is not allowed for ${asked.harness}` };
    if (asked.mode === 'auto' && !folder.auto)
      return { failed: `${asked.folder.name} is not allowed for auto ferrets` };
    return folder;
  };

  const start = async (asked: LinkedStart): Promise<LinkedStarted> => {
    const half = ports.launches.find(each => each.harness === asked.harness);
    if (half === undefined) return { failed: `this machine cannot run ${asked.harness}` };
    const folder = await allowed(asked);
    if ('failed' in folder) return folder;
    // Up to the panes nothing runs, so every failure here is certain.
    let pane: Parameters<LinkedPanes['start']>[0];
    try {
      const home = await ports.homes.make(asked.ferret, kept);
      const built = await half.build({
        home,
        cwd: folder.path,
        ...(asked.model === undefined ? {} : { model: asked.model }),
        ...(asked.effort === undefined ? {} : { effort: asked.effort }),
        mode: asked.mode,
        conversation: asked.conversation,
        instructions: asked.instructions,
        write: async (name, text) => await ports.homes.write(home, name, text),
        which: ports.which,
        hostEnvironment: ports.environment,
      });
      if ('failed' in built) {
        await clear(asked.ferret);
        return built;
      }
      pane = {
        ferret: asked.ferret,
        command: built.command,
        cwd: folder.path,
        execChain: built.execChain,
        harness: asked.harness,
        ...(asked.prompt === undefined ? {} : { prompt: asked.prompt }),
      };
    } catch {
      await clear(asked.ferret);
      return { failed: 'the launch could not be prepared on that machine' };
    }
    // A throw from here is "cannot tell": the home stays, the ferret may be running.
    const started = await ports.panes.start(pane);
    if (started.failed !== undefined) await clear(asked.ferret);
    return started;
  };

  return {
    start,
    stop: async (ferret, how) => {
      const gone = await ports.panes.stop(ferret, how);
      if (gone) await clear(ferret);
      return gone;
    },
    alive: async ferret => {
      const alive = await ports.panes.alive(ferret);
      if (alive === false) await clear(ferret);
      return alive;
    },
    sweep: async () => {
      for (const ferret of await ports.homes.list())
        if ((await ports.panes.alive(ferret)) === false) await clear(ferret);
    },
  };
}
