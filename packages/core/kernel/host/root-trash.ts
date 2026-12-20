import { basename, dirname, join, relative } from 'node:path';
import type { RootHandle, RootIdentity } from '../contract/ports/roots.ts';
import type { FencedPath } from '../contract/bound.ts';
import type { FileIdentity, HostFs, OpenedDirectory } from './adapters/node-fs.ts';
import { same, within } from './fence-guard.ts';
import type { RootRefusal } from './roots.ts';
import { RootError } from './root-reads.ts';

interface TrashScope {
  readonly fs: HostFs;
  readonly base: {
    readonly real: string;
    readonly fence?: { readonly named: string; readonly real: string; readonly places: readonly string[] };
  };
}

/** A root proof may itself throw. That opener is still ours to close, preserving the proof's refusal. */
export async function finishFolderProof(
  folder: OpenedDirectory,
  proof: () => Promise<RootRefusal | undefined>,
  refuse: (reason: RootRefusal) => never,
): Promise<OpenedDirectory> {
  try {
    const problem = await proof();
    if (problem !== undefined) refuse(problem);
    return folder;
  } catch (error) {
    await folder.close().catch(() => undefined);
    throw error;
  }
}

/** The work/worktrees handle entry point, kept beside the move so roots.ts only wires this feature. */
export function workTrash<S extends TrashScope>(
  name: string,
  writable: () => void,
  gate: (path: FencedPath, kind: 'remove') => void,
  own: (path: FencedPath) => Promise<{ readonly full: string; readonly scope: S }>,
  move: ReturnType<typeof rootTrash<S>>,
): NonNullable<RootHandle['trashRename']> {
  return async (from, to, expected, beforeRename) => {
    writable();
    if (name !== 'work' && name !== 'worktrees') throw new RootError('read_only');
    gate(from, 'remove');
    gate(to, 'remove');
    const source = await own(from);
    const target = await own(to);
    if (source.full !== from || target.full !== to) throw new RootError('link_escape');
    await move(source.scope, from, to, expected, beforeRename);
  };
}

/** A work entry moves only to its original relative name below one command-owned trash batch. */
function names(root: string, from: string, to: string): boolean {
  const source = relative(root, from);
  const parts = source.split('/');
  if (
    parts.some(
      part => part === '' || part === '.' || part === '..' || ['.git', '.fy-trash'].includes(part.toLowerCase()),
    )
  )
    return false;
  const target = relative(root, to);
  return /^\.fy-trash\/\d{13}-[a-f0-9]{32}\//u.test(target) && target.split('/').slice(2).join('/') === source;
}

/**
 * Exclusive, descriptor-relative trash move. No copy or ordinary rename fallback exists. A source substituted inside
 * the syscall is restored exclusively if possible, otherwise preserved in trash and refused. Neither path deletes.
 */
export function rootTrash<S extends TrashScope>(checks: {
  readonly openCheckedFolder: (scope: S, real: string) => Promise<OpenedDirectory>;
  readonly heldMember: (scope: S, identity: FileIdentity) => Promise<boolean>;
  readonly heldPlace: (scope: S, path: string) => Promise<boolean>;
  readonly refuse: (reason: RootRefusal) => never;
}): (scope: S, from: string, to: string, expected: RootIdentity, beforeRename?: () => Promise<void>) => Promise<void> {
  const { openCheckedFolder, heldMember, heldPlace, refuse } = checks;
  return async (scope, from, to, expected, beforeRename) => {
    if (!names(scope.base.real, from, to)) return refuse('outside');
    const root = await openCheckedFolder(scope, scope.base.real);
    const held: OpenedDirectory[] = [root];
    let failed = false;
    let closeFailure: { readonly reason: unknown } | undefined;
    try {
      const parent = async (full: string): Promise<OpenedDirectory> => {
        let folder = root;
        let path = scope.base.real;
        const rel = relative(scope.base.real, dirname(full));
        for (const part of rel === '' ? [] : rel.split('/')) {
          const child = await folder.openChild(part).catch((error: unknown) => {
            const code = (error as { readonly code?: string }).code;
            return refuse(
              (error instanceof RootError && error.refusal === 'no_descriptor_reach') ||
                ['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(code ?? '')
                ? 'no_descriptor_reach'
                : 'link_escape',
            );
          });
          folder = child.folder;
          path = join(path, part);
          held.push(folder);
          if (folder.identity.device !== root.identity.device) return refuse('cross_device');
          if ((await heldMember(scope, folder.identity)) || (await heldPlace(scope, path))) return refuse('fenced');
        }
        return folder;
      };
      const source = await parent(from);
      const target = await parent(to);
      const look = async (folder: OpenedDirectory, leaf: string): Promise<FileIdentity | undefined> => {
        const through = folder.entryPath(leaf);
        if (through !== undefined) return await scope.fs.identity(through);
        if (folder.at !== undefined) return await folder.at.identity(leaf);
        return refuse('no_descriptor_reach');
      };
      const leaf = basename(from);
      const placed = basename(to);
      const found = await look(source, leaf);
      if (found === undefined || found.kind === 'other' || !same(expected, found)) return refuse('changed');
      if (found.device !== root.identity.device) return refuse('cross_device');
      if ((await heldMember(scope, found)) || (await heldPlace(scope, from))) return refuse('fenced');
      const fence = scope.base.fence;
      if (
        found.kind === 'directory' &&
        fence !== undefined &&
        [fence.named, fence.real, ...fence.places].some(path => within(from, path))
      )
        return refuse('fenced');
      if ((await look(target, placed)) !== undefined) return refuse('changed');
      const exclusive = source.renameNoReplace;
      if (exclusive === undefined || target.renameNoReplace === undefined) return refuse('no_descriptor_reach');
      await beforeRename?.();
      if (!same(expected, await look(source, leaf))) return refuse('changed');
      await exclusive(leaf, target, placed).catch((error: unknown) => {
        const code = (error as { readonly code?: string }).code;
        if (code === 'EXDEV') return refuse('cross_device');
        if (['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(code ?? '')) return refuse('no_descriptor_reach');
        return refuse('changed');
      });
      const moved = await look(target, placed);
      if (moved?.kind !== found.kind || !same(expected, moved)) {
        await target.renameNoReplace?.(placed, source, leaf).catch(() => undefined);
        await target.sync();
        await source.sync();
        return refuse('changed');
      }
      await target.sync();
      await source.sync();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      const closed = await Promise.allSettled(held.reverse().map(async folder => await folder.close()));
      const failure = closed.find(result => result.status === 'rejected');
      if (!failed && failure?.status === 'rejected') closeFailure = failure;
    }
    if (closeFailure !== undefined) throw closeFailure.reason;
  };
}
