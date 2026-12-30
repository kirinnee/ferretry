import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { gitEnvironment, HARDENED_GIT_ARGUMENTS } from '@ferretry/core-ferrets/contract';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectFolders } from '../lib/ports.ts';
import { worktreeInventory, NO_WORKTREES } from '../lib/worktree-repair.ts';
import { commonDirOfGitFile } from '../features/repos/scan.ts';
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
    gitRootCommits: async root => {
      const done = await git(
        [...HARDENED_GIT_ARGUMENTS, '-C', root, 'rev-list', '--max-parents=0', '--all'],
        gitEnvironment({}, false),
      );
      if (done?.exitCode !== 0) return undefined;
      const roots = [...new Set(done.stdout.trim().split(/\s+/u))].sort();
      return roots.length > 0 && roots.every(id => /^[a-f0-9]{40,64}$/u.test(id)) ? roots : undefined;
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
    repairWorktrees: async (root, moved) => {
      // Reporting only: Git repair can rewrite OTHER inventory entries, even those omitted from its arguments.
      const mapped = (path: string): string =>
        moved !== undefined && (path === moved.from || path.startsWith(moved.from + '/'))
          ? moved.to + path.slice(moved.from.length)
          : path;
      const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
      const common = await git(
        [...HARDENED_GIT_ARGUMENTS, '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
        gitEnvironment({}, false),
      );
      let directory = common?.exitCode === 0 ? common.stdout.trim() : '';
      if (!directory.startsWith('/')) {
        // A moved linked checkout still names its old gitdir. Read that file only to tell the person where to repair it.
        const handle = kernel.roots.root('imports', { subfolder: root });
        const file = handle.resolve('.git');
        try {
          directory = file.ok ? mapped(commonDirOfGitFile(await handle.readText(file.value, 4096), root) ?? '') : '';
        } catch {
          directory = '';
        }
      }
      if (directory === '') return NO_WORKTREES;
      const command = (path: string) => ({
        path,
        command: `git --git-dir ${quote(directory)} worktree repair ${quote(path)}`,
      });
      const listed = await git(
        [...HARDENED_GIT_ARGUMENTS, '--git-dir', directory, 'worktree', 'list', '--porcelain'],
        gitEnvironment({}, false),
      );
      const inventory = listed?.exitCode === 0 ? worktreeInventory(listed.stdout) : [];
      if (inventory.length === 0)
        return {
          repaired: 0,
          left: 1,
          reports: [{ path: root, reason: 'Cannot verify the worktree inventory; no repair command offered.' }],
        };
      const checked: { path: string; needsRepair: boolean; reason?: string }[] = [];
      for (const worktree of inventory) {
        const path = mapped(worktree.path);
        const check = await git(
          [...HARDENED_GIT_ARGUMENTS, '-C', path, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
          gitEnvironment({}, false),
        );
        let owner = check?.exitCode === 0 ? check.stdout.trim() : undefined;
        if (owner === undefined) {
          // A broken Git link can still prove ownership through its .git file, with the same move mapping.
          const handle = kernel.roots.root('imports', { subfolder: path });
          const file = handle.resolve('.git');
          try {
            const common = file.ok ? commonDirOfGitFile(await handle.readText(file.value, 4096), path) : undefined;
            owner = common === undefined ? undefined : mapped(common);
          } catch {
            // Missing or unreadable metadata proves nothing about this inventory entry.
          }
        }
        checked.push({
          path,
          needsRepair: worktree.gone || path !== worktree.path || check?.exitCode !== 0,
          ...(owner === directory
            ? {}
            : {
                reason:
                  owner === undefined
                    ? 'Cannot verify which repository owns this path; no repair command offered.'
                    : 'This path belongs to another repository; no repair command offered.',
              }),
        });
      }
      const uncertain = checked.some(entry => entry.reason !== undefined);
      const reports = uncertain
        ? checked.map(entry => ({
            path: entry.path,
            reason:
              entry.reason ??
              'Ownership verified, but another inventory entry is uncertain; no repair command offered for this repository.',
          }))
        : checked.filter(entry => entry.needsRepair).map(entry => command(entry.path));
      return reports.length === 0 ? NO_WORKTREES : { repaired: 0, left: reports.length, reports };
    },
  };
}

/**
 * The git common directory of `folder` with THREE answers, for the one question whose wrong answer hands out secrets (the project a
 * ferret is stamped with): a repository (its common directory), TRULY none (git's own "not a git repository", exit 128), or NOT KNOWN
 * (no git, a spawn that failed or ran out of time, any other exit, any other sentence), which THROWS. `gitCommonDirectory` above folds
 * the last two into "no repository", which is right for a display and wrong here: a work tree of one project under the folder of another
 * would then be judged by its path. English words are asked for (LC_ALL=C), so the sentence is the one git prints.
 */
export function kernelExactCommonDirectory(
  kernel: Pick<KernelPorts, 'spawn'>,
): (folder: string) => Promise<string | undefined> {
  const ask = async (args: readonly string[]) => {
    try {
      return await kernel.spawn.run('git', args, { env: { LC_ALL: 'C', LANG: 'C' } });
    } catch {
      throw new Error('git could not be asked');
    }
  };
  // ONLY the sentence of a folder with no repository above it ("... (or any of the parent directories): .git", or "... (or any parent
  // up to mount point ...)") is "truly none". A work tree whose repository was moved, removed or is not mounted answers exit 128 too, with
  // "fatal: not a git repository: (null)" or a path: that is NOT KNOWN.
  const notARepository = (done: { readonly exitCode: number | null; readonly stderr: string }): boolean =>
    done.exitCode === 128 &&
    /not a git repository \(or any (of the parent directories|parent up to mount point)/iu.test(done.stderr);
  return async folder => {
    const absolute = await ask(['-C', folder, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (absolute.exitCode === 0 && absolute.stdout.trim().startsWith('/')) return absolute.stdout.trim();
    if (notARepository(absolute)) return undefined;
    // An older git has no `--path-format`: the plain form, resolved against the folder.
    const relative = await ask(['-C', folder, 'rev-parse', '--git-common-dir']);
    if (relative.exitCode === 0 && relative.stdout.trim() !== '') return resolve(folder, relative.stdout.trim());
    if (notARepository(relative)) return undefined;
    throw new Error('git did not say whether this folder is in a repository');
  };
}
