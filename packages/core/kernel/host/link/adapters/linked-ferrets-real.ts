/**
 * THE DISK AND THE PROCESSES BEHIND FERRETS ON A LINKED MACHINE (FT-24 part b): their private homes under the host's state
 * folder, and a spawn that gives every program one environment, the allow list, whatever a caller passes it.
 */
import { lstat, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import type { LinkConsent } from '../../../contract/bus/index.ts';
import type { LinkedPanesFactory } from '../../../contract/host-link.ts';
import type { SpawnOptions, SpawnPort } from '../../../contract/ports/spawn.ts';
import type { GeneratedHosted } from '../../generated-registry.ts';
import { bunSpawn } from '../../adapters/process.ts';
import { makePrivateFolder } from '../../hosted/adapters/real.ts';
import {
  createLinkedFerrets,
  type LinkedHomes,
  type LinkedRunning,
  paneEnvironment,
  socketRefusal,
} from '../lib/linked-ferrets.ts';

/** A name that stays one folder under its parent, whoever it came from. */
const NAME = /^[A-Za-z0-9._-]{1,64}$/u;
const named = (name: string): string => {
  if (!NAME.test(name) || name === '.' || name === '..') throw new Error('that is not a file name');
  return name;
};

const absent = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** The entries of a folder that is really a folder: a link in its place is not followed, and nothing there is nothing. */
async function entries(folder: string) {
  try {
    if (!(await lstat(folder)).isDirectory()) return [];
    return await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (absent(error)) return [];
    throw error;
  }
}

/**
 * The ferrets' homes, each `<root>/homes/<ferret>`, `0700` with `0600` files, and one empty mark in `<root>/open` for each
 * home not cleared yet: what a start of the host looks through, so it never grows with the ferrets that have ended.
 */
export function linkedHomes(root: string): LinkedHomes {
  const homes = `${root}/homes`;
  const open = `${root}/open`;
  const of = (ferret: string): string => `${homes}/${named(ferret)}`;
  /** Removes what `keep` does not name, and answers whether anything is left. */
  const strip = async (home: string, keep: readonly string[]): Promise<boolean> => {
    const found = await entries(home);
    for (const entry of found)
      if (!keep.includes(entry.name)) await rm(`${home}/${entry.name}`, { recursive: true, force: true });
    return found.some(entry => keep.includes(entry.name));
  };
  /** Removes an emptied home, or whatever else stands in its place: a link goes, what it points at stays. */
  const drop = async (home: string): Promise<void> => {
    try {
      await ((await lstat(home)).isDirectory() ? rmdir(home) : rm(home));
    } catch (error) {
      if (!absent(error)) throw error;
    }
  };
  return {
    make: async (ferret, keep) => {
      const home = of(ferret);
      await makePrivateFolder(open);
      // Marked before anything is written, so no file of a launch is ever in a home nothing looks at.
      await writeFile(`${open}/${ferret}`, '', { mode: 0o600 });
      await makePrivateFolder(homes);
      await makePrivateFolder(home);
      await strip(home, keep);
      return home;
    },
    write: async (home, name, text) => await writeFile(`${home}/${named(name)}`, text, { mode: 0o600, flag: 'wx' }),
    clear: async (ferret, keep) => {
      if (!(await strip(of(ferret), keep))) await drop(of(ferret));
      // Last: a clear that stopped halfway is tried again at the next start.
      await rm(`${open}/${ferret}`, { force: true });
    },
    list: async () => (await entries(open)).map(entry => entry.name),
  };
}

/** What a caller may say about one program: everything but its environment, and nothing about limits there are none of. */
const kept = <Options extends SpawnOptions>(options: Options | undefined): Options | undefined => {
  if (options === undefined) return undefined;
  const { env: _env, sealed: _sealed, inheritEnv: _inherit, forFerret: _ferret, ...rest } = options;
  return rest as Options;
};

export function paneSpawn(environment: Readonly<Record<string, string>>): SpawnPort {
  const spawn = bunSpawn(environment);
  return {
    run: async (program, args, options) => await spawn.run(program, args, kept(options)),
    runBytes: async (program, args, options) => await spawn.runBytes(program, args, kept(options)),
    start: (program, args, options) => spawn.start(program, args, kept(options)),
  };
}

export interface LinkedFerretsMachine {
  /** The host's own state folder, already private. */
  readonly stateFolder: string;
  readonly folder: LinkConsent['folder'];
  readonly registry: GeneratedHosted;
  readonly panes: LinkedPanesFactory;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly say: (line: string) => void;
}

export function linkedFerretsOn(machine: LinkedFerretsMachine): LinkedRunning | { readonly refused: string } {
  const socketPath = `${machine.stateFolder}/t.sock`;
  const refused = socketRefusal(socketPath);
  if (refused !== undefined) return { refused };
  const environment = paneEnvironment(machine.environment);
  return createLinkedFerrets({
    folder: machine.folder,
    launches: machine.registry.linkedLaunches ?? [],
    panes: machine.panes({
      spawn: paneSpawn(environment),
      socketPath,
      environmentNames: Object.keys(environment),
      now: machine.now,
      sleep: machine.sleep,
    }),
    homes: linkedHomes(machine.stateFolder),
    which: program => Bun.which(program, { PATH: environment.PATH ?? '' }) ?? undefined,
    environment: machine.environment,
    say: machine.say,
  });
}
