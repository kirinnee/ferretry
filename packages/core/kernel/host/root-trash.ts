import { basename, dirname, relative } from 'node:path';
import type { RootHandle, RootIdentity } from '../contract/ports/roots.ts';
import type { FencedPath } from '../contract/bound.ts';
import type { FileIdentity, HostFs, OpenedDirectory } from './adapters/node-fs.ts';
import { same } from './fence-guard.ts';
import type { RootRefusal } from './roots.ts';
import { RootError } from './root-reads.ts';

interface TrashScope {
  readonly fs: HostFs;
  readonly base: { readonly real: string };
}

/** The work-only handle entry point, kept beside the move so roots.ts only wires this feature. */
export function workTrash<S extends TrashScope>(
  name: string,
  writable: () => void,
  gate: (path: FencedPath, kind: 'remove') => void,
  own: () => Promise<{ readonly scope: S }>,
  move: ReturnType<typeof rootTrash<S>>,
): NonNullable<RootHandle['trashRename']> {
  return async (from, to, expected, beforeRename) => {
    writable();
    if (name !== 'work') throw new RootError('read_only');
    gate(from, 'remove');
    gate(to, 'remove');
    const { scope } = await own();
    await move(scope, from, to, expected, beforeRename);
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
  readonly refuse: (reason: RootRefusal) => never;
}): (scope: S, from: string, to: string, expected: RootIdentity, beforeRename?: () => Promise<void>) => Promise<void> {
  const { openCheckedFolder, heldMember, refuse } = checks;
  return async (scope, from, to, expected, beforeRename) => {
    if (!names(scope.base.real, from, to)) return refuse('outside');
    const root = await openCheckedFolder(scope, scope.base.real);
    const held: OpenedDirectory[] = [root];
    try {
      const parent = async (full: string): Promise<OpenedDirectory> => {
        let folder = root;
        const rel = relative(scope.base.real, dirname(full));
        for (const part of rel === '' ? [] : rel.split('/')) {
          const child = await folder.openChild(part).catch(() => refuse('link_escape'));
          folder = child.folder;
          held.push(folder);
          if (folder.identity.device !== root.identity.device) return refuse('cross_device');
          if (await heldMember(scope, folder.identity)) return refuse('fenced');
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
      if (await heldMember(scope, found)) return refuse('fenced');
      if ((await look(target, placed)) !== undefined) return refuse('changed');
      const exclusive = source.renameNoReplace;
      if (exclusive === undefined) return refuse('no_descriptor_reach');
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
    } finally {
      for (const folder of held.reverse()) await folder.close();
    }
  };
}
