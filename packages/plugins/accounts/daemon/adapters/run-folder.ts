/**
 * The folders of Accounts' SSH key agents and `ssh` shim, over the kernel's own roots (the same shape Git accounts uses for its own):
 *
 * - {@link rootRunFolder}: this plugin's `downloads` folder IS the agents' folder, so its path is the same on every run (a ferret that
 *   outlives a restart keeps the paths it was given). A socket, a `known_hosts` per server and public keys are all it holds.
 * - {@link rootSshShimFolder}: the exact scope `agent-homes/ssh/shims`, which holds the one `ssh` file a ferret's `PATH` starts with.
 */
import type { FencedPath, RootHandle, RootsPort } from '@ferretry/kernel/contract';
import type { RunFolder } from '../../contract/ssh-agents.ts';

type RunRoot = Pick<
  RootHandle,
  'resolve' | 'checkPrivateChain' | 'lstat' | 'remove' | 'publish' | 'makeDirectory' | 'setMode' | 'list'
>;

/** A folder the owner can change while it is being emptied: the mode is only narrowed once it is empty. */
const WORKING_MODE = 0o700;

export function rootRunFolder(root: RunRoot): RunFolder {
  const base = root.resolve('.');
  if (!base.ok) throw new Error('accounts: the agent folder could not be located');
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
      if ((await root.lstat(folder)) === undefined) await root.makeDirectory(folder, { mode: WORKING_MODE });
      await root.setMode(folder, WORKING_MODE);
      for (const entry of await root.list(folder)) await root.remove(`${folder}/${entry}` as FencedPath);
      await root.setMode(folder, mode);
    },
  };
}

/** The shim folder is an exact managed scope: nothing but the one `ssh` file is ever published to it. */
export function rootSshShimFolder(roots: Pick<RootsPort, 'root'>): RunFolder {
  const managed = roots.root('agent-homes', { subfolder: 'ssh' });
  const shims = roots.root('agent-homes', { subfolder: 'ssh/shims' });
  const locate = (root: RootHandle, name = '.'): FencedPath => {
    const found = root.resolve(name);
    if (!found.ok) throw new Error('accounts: the ssh shim folder could not be located');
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
      throw new Error('accounts: shim removal is not supported');
    },
    publish: async (name, text, mode) => {
      if (name !== 'shims/ssh') throw new Error('accounts: unexpected shim name');
      await shims.publish(locate(shims, 'ssh'), new TextEncoder().encode(text), { mode });
    },
    emptyDirectory: async () => {
      throw new Error('accounts: the shim folder has no emptied directory');
    },
  };
}
