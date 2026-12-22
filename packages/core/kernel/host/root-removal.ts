import { basename, dirname, join } from 'node:path';
import type { FileIdentity, HostFs, OpenedDirectory } from './adapters/node-fs.ts';
import type { FolderRemoval, FolderSteps } from './adapters/pinned/descriptor-folder.ts';
import { same } from './fence-guard.ts';
import type { RootRefusal } from './roots.ts';
import type { RootIdentity } from '../contract/ports/roots.ts';
import type { FencedPath, RootHandle, RootName } from '../contract/index.ts';

/** The two directions share the root's existing fence, writable check and held-parent proof. */
export function quarantineMethods<S>(
  name: RootName,
  writable: () => void,
  gate: (path: FencedPath, operation: 'remove') => void,
  parent: (path: FencedPath) => Promise<{ readonly full: string; readonly scope: S }>,
  refuse: (reason: RootRefusal) => never,
  forward: (
    scope: S,
    from: string,
    to: string,
    identity: RootIdentity,
    veto?: () => Promise<void>,
    requireExclusive?: true,
    permit?: () => void,
  ) => Promise<void>,
  reverse: typeof forward,
) {
  const move =
    (act: typeof forward): NonNullable<RootHandle['quarantineRename']> =>
    async (from, to, identity, veto, requireExclusive, permit) => {
      writable();
      if (name !== 'work' && name !== 'worktrees' && name !== 'scratch') return refuse('read_only');
      gate(from, 'remove');
      gate(to, 'remove');
      const source = await parent(from);
      const target = await parent(to);
      if (source.full !== from || target.full !== to) return refuse('link_escape');
      await act(source.scope, source.full, target.full, identity, veto, requireExclusive, permit);
    };
  return { quarantineRename: move(forward), quarantineRestore: move(reverse) };
}

interface RemovalScope {
  readonly fs: HostFs;
  readonly base: { readonly real: string };
  readonly ownerRoot: boolean;
}

/**
 * What a walk does: `all` inspects every entry first (fence and device), `device` is the pre-pass of a continued removal
 * (every entry's device, folders fence-checked, nothing else), and `false` removes.
 */
interface Walk {
  readonly device: bigint;
  readonly inspect: false | 'all' | 'device';
  /** Identity-bound: every entry, and the folder that holds it, is proven on the tree's device right before it goes. */
  readonly bound: boolean;
  readonly beforeDelete?: (relativePath?: string) => Promise<void>;
  readonly afterDelete?: (relativePath: string) => Promise<void>;
  /** Asked with nothing awaited between it and the system call: the last thing before each unlink and rmdir. */
  readonly permit?: () => void;
}

/** Ignore rules must outlive every sibling they classify, including after an interrupted walk reopens. */
const ignoreLast = (left: string, right: string): number =>
  Number(left.toLowerCase() === '.gitignore') - Number(right.toLowerCase() === '.gitignore');

/** Existing removal walk, with the root's fence checks supplied by its owner. */
export function rootRemoval<S extends RemovalScope>(checks: {
  readonly parentScope: (scope: S) => S;
  readonly openCheckedFolder: (scope: S, real: string) => Promise<OpenedDirectory>;
  readonly folderProblem: (scope: S, real: string, opened: FileIdentity) => Promise<RootRefusal | undefined>;
  readonly heldMember: (scope: S, identity: FileIdentity) => Promise<boolean>;
  readonly refuseHeldName: (scope: S, path: string) => Promise<void>;
  readonly refuse: (reason: RootRefusal) => never;
  readonly removed: (scope: S, identity: FileIdentity) => Promise<void>;
}): (
  scope: S,
  full: string,
  onlyIfEmpty: boolean,
  expectedIdentity?: RootIdentity,
  beforeDelete?: (relativePath?: string) => Promise<void>,
  resumed?: true,
  permit?: () => void,
  afterDelete?: (relativePath: string) => Promise<void>,
) => Promise<void | 'deleted' | 'already_missing'> {
  const { parentScope, openCheckedFolder, folderProblem, heldMember, refuseHeldName, refuse, removed } = checks;
  const errnoOf = (error: unknown): string | undefined => (error as { code?: string }).code;

  /** What is at a name now must still be what was judged, on the tree's own device (a mount that arrived since is not). */
  function stillHere(now: FileIdentity | undefined, expected: FileIdentity, device: bigint): void {
    if (now !== undefined && now.device !== device) refuse('cross_device');
    if (!same(expected, now)) refuse('changed');
  }

  /** Today's `removeEntryWithin`: one name at a time, each folder opened without following a link and proven. */
  async function removeWithin(
    scope: S,
    through: string,
    expected: FileIdentity,
    walk: Walk,
    relative = '',
    /** The holding folder, looked at again by name. Absent for the removed tree's own root. */
    holder?: () => Promise<void>,
  ): Promise<void> {
    const { device, inspect, beforeDelete, permit } = walk;
    const directory = expected.kind === 'directory';
    if ((inspect !== 'device' || directory) && (await heldMember(scope, expected))) refuse('fenced');
    if ((directory || walk.bound) && expected.device !== device) refuse('cross_device');
    if (!directory) {
      if (inspect) return;
      await beforeDelete?.(relative);
      if (walk.bound) {
        await holder?.();
        stillHere(await scope.fs.identity(through), expected, device);
      }
      permit?.();
      await scope.fs.unlink(through);
      await walk.afterDelete?.(relative);
      await removed(scope, expected);
      return;
    }
    const folder = await scope.fs.openDirectory(through).catch(() => refuse('changed'));
    try {
      if (!same(expected, folder.identity)) refuse('changed');
      const self = folder.entryPath('');
      if (self === undefined) return refuse('no_descriptor_reach');
      const inside = async () => stillHere(await scope.fs.identity(through), expected, device);
      for (const name of [...(await scope.fs.list(self))].sort(ignoreLast)) {
        const child = folder.entryPath(name) as string;
        const identity = await scope.fs.identity(child);
        if (identity !== undefined) await removeWithin(scope, child, identity, walk, join(relative, name), inside);
      }
    } finally {
      await folder.close();
    }
    if (!inspect) {
      await beforeDelete?.(relative);
      if (walk.bound) await holder?.();
    }
    stillHere(await scope.fs.identity(through), expected, device);
    if (!inspect) {
      permit?.();
      await scope.fs.rmdir(through);
      await walk.afterDelete?.(relative);
      await removed(scope, expected);
    }
  }

  /**
   * `removeWithin` where no path reaches a held folder (macOS): the same walk, one name at a time, but every step goes
   * through the folder's DESCRIPTOR (`FolderSteps`: `unlinkat`, and the working-directory bracket for a listing, an
   * `lstat` and an `rmdir`) and every folder below is opened from its parent's descriptor without following a link, so a
   * folder swapped for a link in the middle of the tree is refused (`changed`), never walked, and nothing outside the
   * proven folder is touched. A name that is not one plain segment is refused `outside`, as the lexical rule would.
   */
  async function removeWithinHeld(
    scope: S,
    steps: FolderSteps,
    removal: FolderRemoval,
    name: string,
    expected: FileIdentity,
    walk: Walk,
    relative = '',
    holder?: () => Promise<void>,
  ): Promise<void> {
    const { device, inspect, beforeDelete, permit } = walk;
    const directory = expected.kind === 'directory';
    const look = async () => await removal.lstat(name).catch(error => heldFailure(error));
    if ((inspect !== 'device' || directory) && (await heldMember(scope, expected))) refuse('fenced');
    if ((directory || walk.bound) && expected.device !== device) refuse('cross_device');
    if (!directory) {
      if (inspect) return;
      await beforeDelete?.(relative);
      if (walk.bound) {
        await holder?.();
        stillHere(await look(), expected, device);
      }
      await steps.unlink(name, permit).catch(error => heldFailure(error));
      await walk.afterDelete?.(relative);
      await removed(scope, expected);
      return;
    }
    const child = await removal.openFolder(name).catch(() => refuse('changed'));
    try {
      if (!same(expected, child.identity)) refuse('changed');
      const inside = child.steps.removal as FolderRemoval;
      const itself = async () => stillHere(await look(), expected, device);
      for (const member of [...(await inside.list().catch(error => heldFailure(error)))].sort(ignoreLast)) {
        const identity = await inside.lstat(member).catch(error => heldFailure(error));
        if (identity !== undefined)
          await removeWithinHeld(scope, child.steps, inside, member, identity, walk, join(relative, member), itself);
      }
    } finally {
      await child.close();
    }
    if (!inspect) {
      await beforeDelete?.(relative);
      if (walk.bound) await holder?.();
    }
    stillHere(await look(), expected, device);
    if (!inspect) {
      await removal.rmdir(name, permit).catch(error => heldFailure(error));
      await walk.afterDelete?.(relative);
      await removed(scope, expected);
    }
  }

  /** What a step through a held folder that failed means to the caller: a folder that is no longer the proven one is `changed`; anything else is the host's own error. */
  function heldFailure(error: unknown): never {
    const code = errnoOf(error);
    if (code === 'EBADF' || code === 'EBUSY') return refuse('changed');
    if (code === 'EINVAL') return refuse('outside');
    throw error;
  }

  /** `remove` of `leaf` in a checked folder through its descriptor and the bracket (the Linux walk, without a path). */
  async function removeHeld(
    scope: S,
    steps: FolderSteps,
    removal: FolderRemoval,
    leaf: string,
    parentDevice: bigint,
    onlyIfEmpty: boolean,
    expectedIdentity?: RootIdentity,
    beforeDelete?: (relativePath?: string) => Promise<void>,
    resumed?: true,
    permit?: () => void,
    afterDelete?: (relativePath: string) => Promise<void>,
  ): Promise<'deleted' | 'already_missing'> {
    const identity = await removal.lstat(leaf).catch(error => heldFailure(error));
    if (identity === undefined) return 'already_missing';
    if (expectedIdentity !== undefined && (identity.kind !== 'directory' || !same(expectedIdentity, identity)))
      refuse('changed');
    if (onlyIfEmpty && identity.kind === 'directory') {
      await beforeDelete?.('');
      const result = await removeEmptyFolder(() => removal.rmdir(leaf, permit).catch(error => heldFailure(error)));
      if (result === 'deleted') {
        await afterDelete?.('');
        await removed(scope, identity);
      }
      return result;
    }
    const bound = expectedIdentity !== undefined;
    // A checkout that is itself a mount (its device is not its containing folder's) is never walked, before any unlink.
    if (bound && identity.device !== parentDevice) refuse('cross_device');
    const walk = { device: identity.device, bound };
    // Inspect the entire tree first: a known mount must not cost even an earlier sibling's contents.
    if (bound)
      await removeWithinHeld(scope, steps, removal, leaf, identity, {
        ...walk,
        inspect: resumed === true ? 'device' : 'all',
      });
    await removeWithinHeld(scope, steps, removal, leaf, identity, {
      ...walk,
      inspect: false,
      beforeDelete,
      permit,
      afterDelete,
    });
    if (expectedIdentity !== undefined && (await removal.lstat(leaf).catch(error => heldFailure(error))) !== undefined)
      refuse('changed');
    return 'deleted';
  }

  /**
   * `rmdir(2)` through the checked folder: ONE syscall both looks for an entry and removes the folder, so no entry can
   * arrive between a look and the removal (a list-then-remove would have that window). Never recurses.
   */
  async function removeEmptyFolder(rmdirIt: () => Promise<void>): Promise<'deleted' | 'already_missing'> {
    try {
      await rmdirIt();
      return 'deleted';
    } catch (error) {
      const code = errnoOf(error);
      if (code === 'ENOTEMPTY' || code === 'EEXIST') return refuse('not_empty');
      if (code === 'ENOENT') return 'already_missing';
      // the name is no longer a folder (a link or a file took its place after the look)
      if (code === 'ENOTDIR') return refuse('changed');
      throw error;
    }
  }

  async function removeChecked(
    scope: S,
    full: string,
    onlyIfEmpty: boolean,
    expectedIdentity?: RootIdentity,
    beforeDelete?: (relativePath?: string) => Promise<void>,
    resumed?: true,
    permit?: () => void,
    afterDelete?: (relativePath: string) => Promise<void>,
  ): Promise<void | 'deleted' | 'already_missing'> {
    const leaf = basename(full);
    const parent = dirname(full);
    const folder =
      full === scope.base.real
        ? await openCheckedFolder(parentScope(scope), parent)
        : await openCheckedFolder(scope, parent);
    try {
      const through = folder.entryPath(leaf);
      if (through === undefined) {
        // No path reaches the folder (macOS) but the host loaded the C calls AND the working-directory bracket: the
        // whole remove, a tree included, goes through the proven folder's descriptor (`FolderSteps.removal`), as on
        // Linux, for an owner's root as for an internal one.
        const steps = folder.at;
        if (steps?.removal !== undefined) {
          const result = await removeHeld(
            scope,
            steps,
            steps.removal,
            leaf,
            folder.identity.device,
            onlyIfEmpty,
            expectedIdentity,
            beforeDelete,
            resumed,
            permit,
            afterDelete,
          );
          if (expectedIdentity !== undefined) await folder.sync();
          return result;
        }
        // Without that reach (S44): an owner root removes nothing, and no root removes a FOLDER, because a by-path
        // `rm -r` after one re-proof of the parent deletes an outside tree when the parent is swapped for a link in
        // between. A file or link leaf of an internal root is unlinked by path (sessions markers, tidy): the leaf is
        // looked at without following it, and `unlink` never removes a tree, so the worst a swapped parent costs is ONE
        // same-named file outside the root. Declared GAP: a host whose C library or bracket could not be loaded.
        if (scope.ownerRoot || expectedIdentity !== undefined) return refuse('no_descriptor_reach');
        const problem = await folderProblem(scope, parent, folder.identity);
        if (problem !== undefined) return refuse(problem);
        await refuseHeldName(scope, join(parent, leaf));
        const found = await scope.fs.identity(join(parent, leaf));
        if (found === undefined) return;
        if (found.kind === 'directory') return refuse('no_descriptor_reach');
        await beforeDelete?.('');
        permit?.();
        await scope.fs.unlink(join(parent, leaf));
        await afterDelete?.('');
        await removed(scope, found);
        return;
      }
      const identity = await scope.fs.identity(through);
      if (identity === undefined) return 'already_missing';
      if (expectedIdentity !== undefined && (identity.kind !== 'directory' || !same(expectedIdentity, identity)))
        refuse('changed');
      if (onlyIfEmpty && identity.kind === 'directory') {
        await beforeDelete?.('');
        const result = await removeEmptyFolder(() => {
          permit?.();
          return scope.fs.rmdir(through);
        });
        if (result === 'deleted') {
          await afterDelete?.('');
          await removed(scope, identity);
        }
        return result;
      }
      const bound = expectedIdentity !== undefined;
      const walk = { device: identity.device, bound };
      // A checkout that is itself a mount (its device is not its folder's) is never walked.
      if (bound && identity.device !== folder.identity.device) refuse('cross_device');
      if (bound)
        await removeWithin(scope, through, identity, { ...walk, inspect: resumed === true ? 'device' : 'all' });
      await removeWithin(scope, through, identity, { ...walk, inspect: false, beforeDelete, permit, afterDelete });
      if (expectedIdentity !== undefined && (await scope.fs.identity(through)) !== undefined) refuse('changed');
      if (expectedIdentity !== undefined) await folder.sync();
      return 'deleted';
    } finally {
      await folder.close();
    }
  }

  return removeChecked;
}

const UNSUPPORTED = new Set(['EINVAL', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP']);

/** A quarantine moves first, then proves what moved. No deletion occurs here, even on a failed proof. */
export function rootQuarantine<S extends RemovalScope>(checks: {
  readonly openCheckedFolder: (scope: S, real: string) => Promise<OpenedDirectory>;
  readonly heldMember: (scope: S, identity: FileIdentity) => Promise<boolean>;
  readonly refuse: (reason: RootRefusal) => never;
  readonly restore?: boolean;
}): (
  scope: S,
  from: string,
  to: string,
  expected: RootIdentity,
  beforeRename?: () => Promise<void>,
  requireExclusive?: true,
  permit?: () => void,
) => Promise<void> {
  const { openCheckedFolder, heldMember, refuse } = checks;
  return async (scope, from, to, expected, beforeRename, requireExclusive, permit) => {
    // The permit's own refusal is the answer, never read as "the folder changed".
    let denied: { readonly error: unknown } | undefined;
    const last =
      permit &&
      (() => {
        try {
          permit();
        } catch (error) {
          denied = { error };
          throw error;
        }
      });
    if (
      dirname(from) !== dirname(to) ||
      !/^\.fy-remove-[a-zA-Z0-9_-]+$/.test(basename(checks.restore ? from : to)) ||
      from === to
    )
      refuse('outside');
    const parent = await openCheckedFolder(scope, dirname(from));
    try {
      const source = basename(from);
      const target = basename(to);
      const look = async (leaf: string): Promise<FileIdentity | undefined> => {
        const through = parent.entryPath(leaf);
        if (through !== undefined) return await scope.fs.identity(through);
        if (parent.at !== undefined) return await parent.at.identity(leaf);
        return refuse('no_descriptor_reach');
      };
      const before = await look(source);
      if (before?.kind !== 'directory' || !same(expected, before)) return refuse('changed');
      if (await heldMember(scope, before)) return refuse('fenced');
      if ((await look(target)) !== undefined) return refuse('changed');
      let exclusive = parent.renameNoReplace;
      if (exclusive !== undefined) {
        await beforeRename?.();
        try {
          await exclusive(source, parent, target, last);
        } catch (error) {
          if (denied !== undefined) throw denied.error;
          if (!UNSUPPORTED.has((error as { code?: string }).code ?? '')) return refuse('changed');
          exclusive = undefined;
        }
      }
      if (exclusive === undefined) {
        if (checks.restore || requireExclusive) return refuse('no_descriptor_reach');
        process.emitWarning(
          'Worktree quarantine: exclusive rename unavailable; using descriptor-relative rename with destination precheck. A concurrent empty destination can be replaced.',
        );
        if ((await look(target)) !== undefined) return refuse('changed');
        const fromAt = parent.entryPath(source);
        const toAt = parent.entryPath(target);
        await beforeRename?.();
        if (fromAt !== undefined && toAt !== undefined) {
          last?.();
          await scope.fs.rename(fromAt, toAt).catch(() => refuse('changed'));
        } else if (parent.at !== undefined)
          await parent.at
            .renameInto(source, parent, target, last)
            .catch(() => (denied === undefined ? refuse('changed') : Promise.reject(denied.error)));
        else return refuse('no_descriptor_reach');
      }
      const moved = await look(target);
      if (moved?.kind !== 'directory' || !same(expected, moved)) {
        // A plain rename back could replace a newly arrived original. Only an atomic exclusive restore is safe.
        if (exclusive !== undefined) await exclusive(target, parent, source).catch(() => undefined);
        await parent.sync();
        return refuse('changed');
      }
      await parent.sync();
    } finally {
      await parent.close();
    }
  };
}
