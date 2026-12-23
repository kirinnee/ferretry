import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, RootHandle, RootIdentity } from '@ferretry/kernel/contract';
import { userInfo } from 'node:os';

/**
 * Whether a folder IS the home folder of the user the daemon runs as, and holds no git checkout at all (docs/repo-trust.md ›
 * Your own home folder). Only a certain yes is a `true`: every doubt, error and odd shape is `false`, so the ordinary approval
 * decides.
 *
 * - The home is the account database's (`userInfo().homedir`, the passwd entry of the running user), never `$HOME` or a spelling a
 *   caller offers.
 * - The folder is the home by IDENTITY: the same device and inode as the home, and itself no link anywhere in its path (its parent's
 *   real path is the parent as given and the folder's own leaf is a directory, not a link), so a link to the home is not the
 *   home. Each is looked at as a name inside its PARENT, through a read-only root scoped to that parent (`roots`): a root names
 *   what is inside it, never itself.
 * - Git must say "not a git repository" for it (the C locale is forced). A checkout in it or above it (a dotfiles repository), a
 *   git that could not be run, and any other answer (a refusal for another owner, a timeout) are all "not sure".
 */
export function ownHomeCheck(
  spawn: Pick<KernelPorts['spawn'], 'run'>,
  roots: (folder: string) => RootHandle,
  homeOf: () => string = () => userInfo().homedir,
): (folder: string) => Promise<boolean> {
  /** A folder's own identity (the leaf not followed) and whether its path holds no link: `undefined` when the root cannot name it. */
  const looked = async (folder: string): Promise<{ plain: boolean; identity: RootIdentity } | undefined> => {
    const slash = folder.lastIndexOf('/');
    const name = folder.slice(slash + 1);
    const parent = slash === 0 ? '/' : folder.slice(0, slash);
    if (name === '' || name === '.' || name === '..') return undefined;
    const handle = roots(parent);
    const inside = handle.resolve(name);
    const self = handle.resolve('');
    if (!inside.ok || !self.ok) return undefined;
    if ((await handle.lstat(inside.value))?.kind !== 'directory') return undefined;
    const identity = await handle.fileIdentity(inside.value);
    return identity === undefined
      ? undefined
      : { plain: String(await handle.realPath(self.value)) === parent, identity };
  };
  return async folder => {
    try {
      const root = folder.replace(/\/+$/u, '');
      const home = homeOf().replace(/\/+$/u, '');
      if (
        !root.startsWith('/') ||
        !home.startsWith('/') ||
        root.split('/').some((part, at) => at > 0 && (part === '' || part === '.' || part === '..'))
      )
        return false;
      const [here, there] = await Promise.all([looked(root), looked(home)]);
      if (here === undefined || there === undefined || !here.plain) return false;
      if (here.identity.device !== there.identity.device || here.identity.inode !== there.identity.inode) return false;
      const done = await spawn.run('git', [...HARDENED_GIT_ARGUMENTS, '-C', root, 'rev-parse', '--git-dir'], {
        env: gitEnvironment({}, false),
      });
      return done.exitCode === 128 && /not a git repository/u.test(done.stderr);
    } catch {
      return false;
    }
  };
}
