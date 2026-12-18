import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectFolders } from '../lib/ports.ts';
import { countRepair, linkedWorktrees, NO_WORKTREES } from '../lib/worktree-repair.ts';
import { cloneWithProgress } from './clone-progress.ts';
import { kernelCloneInto } from './clone-into.ts';

/**
 * The folder and git questions registering a project asks, through the kernel's roots and spawn ports only. The
 * owner names the folder, so it is read through the `imports` root (outside Ferretry's own home, links resolved,
 * device files refused) rather than by path.
 */
export function kernelFolders(
  kernel: Pick<KernelPorts, 'roots' | 'spawn' | 'paths'> & Partial<Pick<KernelPorts, 'clock'>>,
): ProjectFolders {
  const git = async (args: readonly string[], env?: Readonly<Record<string, string>>) => {
    try {
      return await kernel.spawn.run('git', args, env === undefined ? undefined : { env });
    } catch {
      // A host without git makes the spawn itself fail, which is not a non-zero exit.
      return undefined;
    }
  };
  const gitOk = async (args: readonly string[], env?: Readonly<Record<string, string>>): Promise<void> => {
    const done = await git(args, env);
    if (done?.exitCode === 0) return;
    throw new Error(`git ${args[0] ?? 'operation'} failed`);
  };
  const realPathOf = async (path: string): Promise<string> => {
    const handle = kernel.roots.root('imports', { subfolder: path });
    const fenced = handle.resolve('');
    if (!fenced.ok) return path;
    try {
      return await handle.realPath(fenced.value);
    } catch {
      return path;
    }
  };
  return {
    isDirectory: async path => {
      const handle = kernel.roots.root('imports', { subfolder: path });
      const fenced = handle.resolve('');
      if (!fenced.ok) return false;
      try {
        return (await handle.stat(fenced.value))?.kind === 'directory';
      } catch {
        return false;
      }
    },
    mayName: async path => kernel.roots.root('imports', { subfolder: path }).resolve('').ok,
    canonical: async path => {
      // Git resolves links for a work tree; any other folder is resolved through its `imports` root handle, so a link to
      // the home (or above) is judged as the folder it really is. Only a failed read leaves the path as given.
      const done = await git(['-C', path, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--show-prefix']);
      if (done?.exitCode === 0) {
        const [top, prefix = ''] = done.stdout.split('\n');
        if (top !== undefined && top.startsWith('/')) {
          return prefix.trim() === '' ? top : `${top.replace(/\/+$/, '')}/${prefix.trim().replace(/\/+$/, '')}`;
        }
      }
      return await realPathOf(path);
    },
    makeDirectory: async path => {
      try {
        const done = await kernel.spawn.run('mkdir', ['-m', '700', '--', path]);
        if (done.exitCode === 0) return;
      } catch {
        // falls through to the one sentence below
      }
      throw new Error('project folder could not be created');
    },
    gitInit: async path => await gitOk(['init', path]),
    gitClone: async (url, path, progress) => await cloneWithProgress(kernel, url, path, progress),
    gitCloneInto: kernelCloneInto(kernel),
    gitCommonDirectory: async root => {
      const absolute = await git(['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
      const out = absolute?.exitCode === 0 ? absolute.stdout.trim() : '';
      if (out.startsWith('/')) return out;
      const relative = await git(['-C', root, 'rev-parse', '--git-common-dir']);
      const plain = relative?.exitCode === 0 ? relative.stdout.trim() : '';
      return plain === '' ? undefined : resolve(root, plain);
    },
    home: async () => await realPathOf(kernel.paths.home()),
    tempRoots: async () => [...new Set([tmpdir(), await realPathOf(tmpdir())])],
    gitRemote: async root => {
      // Hardened like every Git child that runs in a folder somebody else chose.
      const done = await git(
        [...HARDENED_GIT_ARGUMENTS, '-C', root, 'config', '--get-regexp', String.raw`^remote\..+\.url$`],
        gitEnvironment({}, false),
      );
      if (done?.exitCode !== 0) return undefined;
      const urls = done.stdout
        .split('\n')
        .map(line => /^remote\.(.+)\.url (.+)$/u.exec(line.trim()))
        .flatMap(match =>
          match?.[1] === undefined || match[2] === undefined ? [] : [{ name: match[1], url: match[2] }],
        );
      return (urls.find(entry => entry.name === 'origin') ?? urls[0])?.url;
    },
    isCheckout: async (root, common) => {
      // The hardened arguments and scrubbed environment every other Git child of the product gets: this runs in a folder a
      // ferret chose, so the repository's own configuration must run nothing.
      const done = await git(
        [
          ...HARDENED_GIT_ARGUMENTS,
          '-C',
          root,
          'rev-parse',
          '--path-format=absolute',
          '--is-bare-repository',
          '--show-toplevel',
          '--git-common-dir',
        ],
        gitEnvironment({}, false),
      );
      if (done?.exitCode !== 0) return false;
      const [bare, top, commonDirectory] = done.stdout.split('\n');
      return bare === 'false' && top === root && commonDirectory === common;
    },
    repairWorktrees: async root => {
      // The same hardened Git child: the repository's own configuration runs nothing, and only paths git itself lists are touched.
      const hardened = [...HARDENED_GIT_ARGUMENTS, '-C', root, 'worktree'];
      const listed = await git([...hardened, 'list', '--porcelain'], gitEnvironment({}, false));
      if (listed?.exitCode !== 0) return NO_WORKTREES;
      const linked = linkedWorktrees(listed.stdout);
      const asked = linked.filter(worktree => !worktree.gone).map(worktree => worktree.path);
      const gone = linked.length - asked.length;
      if (asked.length === 0) return { repaired: 0, left: gone };
      // Git exits non-zero when any one path could not be fixed yet still fixes the others: its lines say which.
      const done = await git([...hardened, 'repair', ...asked], gitEnvironment({}, false));
      return done === undefined ? { repaired: 0, left: linked.length } : countRepair(done.stderr, asked, gone);
    },
  };
}
