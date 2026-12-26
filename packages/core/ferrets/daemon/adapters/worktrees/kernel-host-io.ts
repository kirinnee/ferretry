import path from 'node:path';
import type {
  FencedPath,
  FerretId,
  PinnedWorkingDirectory,
  RootHandle,
  SpawnBytesResult,
} from '@ferretry/kernel/contract';
import type { GitByteSpawn } from '../git/runner.ts';
import { GitNotInstalledError, isProgramMissing } from '../../lib/worktrees/git-invocation.ts';
import { createRepoWorktreeAccess, type RepoWorktreeAccess } from './repo-access.ts';
import type { GitWorkingDirectory, WorktreeDirectoryPinner, WorktreeFileSystem } from '../../lib/worktrees/ports.ts';

/**
 * The managed-worktree module's host IO, over the kernel's roots (today's `NodeWorktreeFileSystem`, Git spawn and
 * directory pinner, which a subsystem may not own: `banned-globals`).
 *
 * Every absolute path the module names is routed to the ROOT that may reach it, and the root's own fence judges it:
 *
 * - a path inside the managed folder (`<home>-worktrees`, the `worktrees` root) goes to that root;
 * - any other path (the repository a checkout is made from) must be inside a ferret's own folder, and goes to that
 *   ferret's `work` root (outside the daemon's fence, no link followed out of it).
 *
 * - for a LISTING asked about a registered project (`registered`), the folders that project's own record names: the
 *   daemon looked them up in its project registry by the project's id, and they go to a READ-ONLY `imports` root scoped
 *   to each folder. A caller's path never becomes one of them.
 *
 * A path no root reaches is refused in words, never reached by name. That is the one place this is narrower than
 * today's daemon, which could name any folder: a checkout is made only from a repository a ferret works in.
 */

/** The ferrets standing in folders: where the `work` roots are. */
interface FerretFolder {
  readonly id: FerretId;
  readonly folder: string;
}

export interface KernelWorktreeHostInputs {
  /**
   * How to get git on THIS computer, as the end of a sentence: the daemon looks up the package managers that are there (by name,
   * nothing is run). Asked only when git itself could not be started; without it the refusal names the commonest lines.
   */
  readonly gitAdvice?: () => Promise<string>;
  readonly worktrees: RootHandle;
  readonly work: (ferret: FerretId) => RootHandle;
  readonly ferrets: () => readonly FerretFolder[];
  /**
   * Folders a registered project's record names, with a read-only root scoped to ONE of them. Only the daemon's own
   * registry lookup fills `folders`; nothing a client sent does.
   */
  readonly registered?: {
    readonly folders: readonly string[];
    readonly root: (folder: string) => RootHandle;
  };
  readonly spawn: {
    runBytes(
      program: string,
      args: readonly string[],
      options: {
        readonly cwd?: FencedPath | PinnedWorkingDirectory;
        readonly env?: Readonly<Record<string, string>>;
        readonly stdin?: string | Uint8Array;
        readonly timeout?: import('@ferretry/std').Duration;
        readonly maxStdoutBytes?: number;
        readonly maxStderrBytes?: number;
        readonly signal?: AbortSignal;
      },
    ): Promise<SpawnBytesResult>;
  };
}

export interface KernelWorktreeHostIo {
  readonly repoAccess: RepoWorktreeAccess;
  readonly git: GitByteSpawn;
  readonly fileSystem: WorktreeFileSystem;
  readonly pinner: WorktreeDirectoryPinner;
  readonly managedRoot: string;
}

const within = (parent: string, child: string): boolean => {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** The host IO, or `undefined` when the `worktrees` root has no folder to name (this daemon then hosts no checkouts). */
export function createKernelWorktreeHostIo(input: KernelWorktreeHostInputs): KernelWorktreeHostIo | undefined {
  const managed = input.worktrees.resolve('.');
  if (!managed.ok) return undefined;
  const managedRoot: string = managed.value;

  const route = (target: string): { readonly root: RootHandle; readonly fenced: FencedPath } => {
    if (!path.isAbsolute(target)) throw new Error(`a managed-worktree path must be absolute: ${target}`);
    const candidates: RootHandle[] = [];
    if (within(managedRoot, target)) candidates.push(input.worktrees);
    else {
      for (const ferret of input.ferrets()) if (within(ferret.folder, target)) candidates.push(input.work(ferret.id));
      for (const folder of input.registered?.folders ?? [])
        if (within(folder, target)) candidates.push(input.registered!.root(folder));
    }
    for (const root of candidates) {
      const resolved = root.resolve(target);
      if (resolved.ok) return { root, fenced: resolved.value };
    }
    throw new Error(`this daemon may not reach ${target}: a managed checkout is made only from a ferret's own folder`);
  };

  const fileSystem: WorktreeFileSystem = {
    listDirectory: async target => {
      const { root, fenced } = route(target);
      return await root.list(fenced);
    },
    restoreQuarantine: async (quarantine, target, expected, beforeRename) => {
      const { root, fenced } = route(quarantine);
      const to = root.resolve(target);
      if (!to.ok) throw new Error('restore target is outside the managed root');
      const [device, inode] = expected.split(':').map(BigInt);
      await root.quarantineRestore!(fenced, to.value, { device: device!, inode: inode! }, beforeRename);
    },
    removeFile: async (target, beforeDelete) => {
      const { root, fenced } = route(target);
      const stat = await root.lstat(fenced);
      const identity = await root.fileIdentity(fenced);
      if (stat?.kind !== 'file' || identity === undefined) throw new Error('the metadata file changed');
      await root.remove(fenced, {
        onlyIfEmpty: true,
        beforeDelete: async () => {
          const again = await root.fileIdentity(fenced);
          if (
            (await root.lstat(fenced))?.kind !== 'file' ||
            again?.device !== identity.device ||
            again.inode !== identity.inode
          )
            throw new Error('the metadata file changed');
          await beforeDelete();
        },
      });
    },
    directoryIdentity: async target => {
      const { root, fenced } = route(target);
      if ((await fileSystem.type(target)) !== 'directory') return undefined;
      const identity = await root.fileIdentity(fenced);
      return identity === undefined ? undefined : `${identity.device}:${identity.inode}`;
    },
    quarantineRename: async (target, quarantine, expected, beforeRename, requireExclusive, permit) => {
      const { root, fenced } = route(target);
      const to = root.resolve(quarantine);
      if (!to.ok) throw new Error('quarantine is outside the managed root');
      const [device, inode] = expected.split(':').map(BigInt);
      await root.quarantineRename!(
        fenced,
        to.value,
        { device: device!, inode: inode! },
        beforeRename,
        requireExclusive,
        permit,
      );
    },
    removeTree: async (target, expected, beforeDelete, resumed, permit, afterDelete) => {
      const { root, fenced } = route(target);
      const [device, inode] = expected.split(':').map(BigInt);
      const result = await root.remove(fenced, {
        expectedIdentity: { device: device!, inode: inode! },
        beforeDelete,
        ...(resumed === true ? { resumed } : {}),
        ...(permit === undefined ? {} : { permit }),
        ...(afterDelete === undefined ? {} : { afterDelete }),
      });
      if (result === undefined) throw new Error('identity-bound removal did not report its outcome');
      return result;
    },
    makeDirectory: async (target, mode) => {
      const { root, fenced } = route(target);
      await root.makeDirectory(fenced, { mode });
    },
    realPath: async target => {
      const { root, fenced } = route(target);
      return await root.realPath(fenced);
    },
    type: async target => {
      const { root, fenced } = route(target);
      // A root names no leaf of its own: its own folder is looked at with `stat` (it is no link the fence let in).
      const own = root.resolve('.');
      if (own.ok && own.value === fenced) return (await root.stat(fenced))?.kind ?? 'missing';
      const stat = await root.lstat(fenced);
      return stat === undefined ? 'missing' : stat.kind;
    },
    readText: async target => {
      const { root, fenced } = route(target);
      return await root.readText(fenced);
    },
    writeText: async (target, content, mode) => {
      const { root, fenced } = route(target);
      await root.writeText(fenced, content, { mode, exclusive: true });
    },
  };

  const pinner: WorktreeDirectoryPinner = {
    pin: async cwd => {
      const { root, fenced } = route(cwd);
      const held = await root.pin(fenced);
      try {
        const own = await held.open('');
        try {
          const identity = own.identities.at(-1);
          if (identity === undefined || own.metadata.type !== 'dir') throw new Error('checkout identity unavailable');
          return {
            rootReal: held.rootReal,
            identity: `${identity.dev}:${identity.ino}`,
            policyCwd: held.policyCwd,
            close: async () => await held.close(),
          };
        } finally {
          await own.close();
        }
      } catch (error) {
        await held.close();
        throw error;
      }
    },
  };

  const git: GitByteSpawn = {
    runBytes: async (program, args, options) => {
      const cwd: GitWorkingDirectory | undefined = options.cwd;
      // A pin is already the kernel's own; a folder named by string is judged by the root that reaches it.
      const fenced = cwd === undefined || typeof cwd !== 'string' ? cwd : route(cwd).fenced;
      const { cwd: _named, ...rest } = options;
      try {
        return await input.spawn.runBytes(program, args, {
          ...rest,
          ...(fenced === undefined ? {} : { cwd: fenced }),
        });
      } catch (error) {
        // Git missing: say so with the line of the package manager that is there (the runner's own refusal has only the commonest lines).
        if (!isProgramMissing(error)) throw error;
        throw new GitNotInstalledError(await input.gitAdvice?.().catch(() => undefined));
      }
    },
  };

  return { git, fileSystem, pinner, managedRoot, repoAccess: createRepoWorktreeAccess(route) };
}
