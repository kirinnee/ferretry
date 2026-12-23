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
 * - The folder is the home by IDENTITY: the same device and inode as the home, and itself no link anywhere in its path (its real
 *   path is the folder as given), so a link to the home is not the home. Both are looked at through a read-only root scoped to
 *   the one folder (`roots`).
 * - Git must say "not a git repository" for it (the C locale is forced). A checkout in it or above it (a dotfiles repository), a
 *   git that could not be run, and any other answer (a refusal for another owner, a timeout) are all "not sure".
 */
export function ownHomeCheck(
  spawn: Pick<KernelPorts['spawn'], 'run'>,
  roots: (folder: string) => RootHandle,
  homeOf: () => string = () => userInfo().homedir,
): (folder: string) => Promise<boolean> {
  /** The folder's own identity, and its real path: `undefined` when the root cannot name it. */
  const looked = async (folder: string): Promise<{ real: string; identity: RootIdentity } | undefined> => {
    const handle = roots(folder);
    const at = handle.resolve('');
    if (!at.ok) return undefined;
    const real = await handle.realPath(at.value);
    if ((await handle.lstat(real))?.kind !== 'directory') return undefined;
    const identity = await handle.fileIdentity(real);
    return identity === undefined ? undefined : { real: String(real), identity };
  };
  return async folder => {
    try {
      const root = folder.replace(/\/+$/u, '');
      const home = homeOf().replace(/\/+$/u, '');
      if (!root.startsWith('/') || !home.startsWith('/')) return false;
      const [here, there] = await Promise.all([looked(root), looked(home)]);
      if (here === undefined || there === undefined || here.real !== root) return false;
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
