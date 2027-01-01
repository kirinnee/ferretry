/** The agents' folder over this plugin's own kernel-made `downloads` root: `<home>/state/git-accounts/downloads`. */
import type { FencedPath, RootHandle, RootsPort } from '@ferretry/kernel/contract';
import type { RunFolder } from '@ferretry/plugin-accounts/contract';
import { FERRET_SETTINGS_NAME, type SettingsFolder } from '../features/launch/ferret-settings.ts';
import { CLOSED_PUSHES_FILE } from '../lib/closed-pushes.ts';

type RunRoot = Pick<
  RootHandle,
  'resolve' | 'checkPrivateChain' | 'lstat' | 'remove' | 'publish' | 'makeDirectory' | 'setMode' | 'list'
>;

/** A folder the owner can change while it is being emptied: the mode is only narrowed once it is empty. */
const WORKING_MODE = 0o700;

/** The tail of each folder's queue. A tail never rejects, so a failed run is never kept: the next in line runs anew. */
const turns = new Map<string, Promise<void>>();

/**
 * Emptying a folder is several steps (make, open, clear, narrow) and two launches that interleave them break each other:
 * one removes the folder under the other's mode change. So the work on ONE folder path runs one at a time, in the order
 * asked, for every adapter in this file (a pane's `gh` config and a GPG public home both come through here). There is no
 * timer: the next run starts the moment the one before it settles, whether it worked or not. Another folder never waits.
 */
function inTurn<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const run = (turns.get(folder) ?? Promise.resolve()).then(work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  turns.set(folder, tail);
  void tail.then(() => {
    if (turns.get(folder) === tail) turns.delete(folder);
  });
  return run;
}

/**
 * The root's folder IS the run folder, so its path is the same on every run (no kernel port names a state file's path;
 * Terminals finds its tmux socket the same way, a declared gap). Nothing in it is ever listed to a ferret: the root is
 * the plugin's, and a socket, a pinned `known_hosts` and public keys are all it holds.
 */
export function rootRunFolder(root: RunRoot): RunFolder {
  const base = root.resolve('.');
  if (!base.ok) throw new Error('git-accounts: the agent folder could not be located');
  const path = base.value.replace(/\/\.?$/u, '') as FencedPath;
  const at = (name: string): FencedPath => `${path}/${name}` as FencedPath;
  return {
    path,
    isPrivate: async () => {
      try {
        return (await root.checkPrivateChain(path)).ok;
      } catch {
        return false;
      }
    },
    remove: async name => {
      if ((await root.lstat(at(name))) !== undefined) await root.remove(at(name));
    },
    publish: async (name, text, mode) => {
      await root.publish(at(name), new TextEncoder().encode(text), { mode });
    },
    emptyDirectory: async (name, mode) => {
      const folder = at(name);
      await inTurn(folder, async () => {
        if ((await root.lstat(folder)) === undefined) await root.makeDirectory(folder, { mode: WORKING_MODE });
        await root.setMode(folder, WORKING_MODE);
        for (const entry of await root.list(folder)) await root.remove(`${folder}/${entry}` as FencedPath);
        await root.setMode(folder, mode);
      });
    },
  };
}

/** The programs every pane's `PATH` starts with; the folder takes no other name. */
const SHIMS: ReadonlySet<string> = new Set(['shims/gh', 'shims/git-ssh', 'shims/git-refuse-to-sign']);
/** More than any settings file this plugin writes; a larger one is not read. */
const MOST_SETTINGS = 1024 * 1024;

/**
 * Shim repair owns two EXACT scopes under agent-homes, separate from downloads; beside them lies ONE file, the closed pushes. Each base is checked against the
 * home anchor; a symlink to a sibling is refused. Removing the config is ONE descriptor-relative tree removal,
 * rather than a list followed by separately resolved removes that a swapped parent could redirect.
 */
export function rootGhShimFolder(roots: Pick<RootsPort, 'root'>): RunFolder {
  const managed = roots.root('agent-homes', { subfolder: 'gh' });
  const shims = roots.root('agent-homes', { subfolder: 'gh/shims' });
  const config = roots.root('agent-homes', { subfolder: 'gh/pane-gh-config' });
  const locate = (root: RootHandle, name = '.'): FencedPath => {
    const found = root.resolve(name);
    if (!found.ok) throw new Error('git-accounts: GitHub client unavailable');
    return found.value;
  };
  const path = locate(managed).replace(/\/\.?$/u, '');
  return {
    path,
    isPrivate: async () => {
      await managed.makeDirectory(locate(managed), { mode: 0o700 });
      return (await managed.checkPrivateChain(locate(managed))).ok;
    },
    remove: async () => {
      throw new Error('git-accounts: shim removal is not supported');
    },
    publish: async (name, text, mode) => {
      if (name === CLOSED_PUSHES_FILE) {
        await managed.publish(locate(managed, name), new TextEncoder().encode(text), { mode });
        return;
      }
      if (!SHIMS.has(name)) throw new Error('git-accounts: unexpected shim name');
      await shims.publish(locate(shims, name.slice('shims/'.length)), new TextEncoder().encode(text), { mode });
    },
    emptyDirectory: async (name, mode) => {
      if (name !== 'pane-gh-config') throw new Error('git-accounts: unexpected config folder');
      // One turn per folder path: an install and a close (or ten launches) never remove it under each other's mode change.
      await inTurn(locate(config), async () => {
        // Creating through the scoped base proves it is a plain folder before any recursive removal.
        await config.makeDirectory(locate(config), { mode: 0o700 });
        await managed.setMode(locate(config), 0o700);
        await config.remove(locate(config));
        await config.makeDirectory(locate(config), { mode });
        await managed.setMode(locate(config), mode);
      });
    },
  };
}

/** The ferrets' own settings files, in the same private folder as the closed pushes: one plain file each, written whole or not at all. */
export function rootSettingsFolder(roots: Pick<RootsPort, 'root'>): SettingsFolder {
  const managed = roots.root('agent-homes', { subfolder: 'gh' });
  const base = managed.resolve('.');
  if (!base.ok) throw new Error('git-accounts: the Git settings folder could not be located');
  const path = base.value.replace(/\/\.?$/u, '') as FencedPath;
  const at = (name: string): FencedPath => {
    if (!FERRET_SETTINGS_NAME.test(name)) throw new Error('git-accounts: unexpected settings name');
    return `${path}/${name}` as FencedPath;
  };
  return {
    path,
    isPrivate: async () => {
      // The folder as the root itself spells it, as `rootGhShimFolder` does.
      await managed.makeDirectory(base.value, { mode: 0o700 });
      return (await managed.checkPrivateChain(base.value)).ok;
    },
    read: async name => {
      const file = await managed.lstat(at(name));
      if (file === undefined) return undefined;
      // A link, a folder or a socket in its place is never followed or written through.
      if (file.kind !== 'file') throw new Error('git-accounts: not a settings file');
      return await managed.readText(at(name), MOST_SETTINGS);
    },
    publish: async (name, text, mode) => {
      await managed.publish(at(name), new TextEncoder().encode(text), { mode });
    },
    remove: async name => {
      if ((await managed.lstat(at(name))) !== undefined) await managed.remove(at(name));
    },
  };
}
