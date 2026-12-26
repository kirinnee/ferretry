import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type { FencedPath } from '../contract/bound.ts';
import type { RootPieces } from '../contract/ports/roots.ts';
import type { FileIdentity, HostFs, OpenedDirectory, OpenedPiece } from './adapters/node-fs.ts';
import { RootError, type RootRefusal } from './root-reads.ts';

/** One read of the temp while its hash is taken: small enough that a large file never sits in memory. */
const HASH_WINDOW_BYTES = 1024 * 1024;

/** The folder steps a write in pieces needs, as `roots.ts` has them for a publish (one spelling for both hosts). */
export interface PieceWork {
  create(leaf: string, data: Uint8Array, mode: number): Promise<FileIdentity>;
  drop(leaf: string): Promise<void>;
}

/** What `roots.ts` lends this file: its checked places and its refusals, so no fence rule is spelled twice. */
export interface PieceDeps<S extends { readonly fs: HostFs }> {
  /** The write gate, the project gate and the checked parent of `path`; the folders below may be made (`create`). */
  reach(path: FencedPath, create: boolean): Promise<{ readonly full: string; readonly scope: S }>;
  /** The checked, held folder at `full` (made with `0700` when `make`); the caller closes it. */
  folder(
    scope: S,
    full: string,
    make: boolean,
  ): Promise<{ readonly folder: OpenedDirectory; readonly real: string; readonly created: readonly string[] }>;
  /** Syncs the folders a creation made, parent first, so their names are durable before anything is written below. */
  persist(scope: S, created: readonly string[], real: string): Promise<void>;
  /** Refuses a name that is a private place or the fence's. */
  heldName(scope: S, path: string): Promise<void>;
  work(scope: S, folder: OpenedDirectory, real: string): PieceWork;
  /** Holds the pin of `full` (a private file the host watches) around `run`, as `publish` does. */
  pinning<T>(full: string, run: () => Promise<T>): Promise<T>;
  refuse(reason: RootRefusal): never;
  errno(error: unknown): string | undefined;
  join(real: string, leaf: string): string;
}

/** The closures of one root handle that a write in pieces goes through (its gates and its pin). */
export interface PieceLocal<S> {
  /** Whether this root takes files in pieces at all (`takesPieces`): asked FIRST, in every call, else `read_only`. */
  readonly takesPieces: boolean;
  writable(): void;
  gate(path: FencedPath, use: 'file'): void;
  realParent(path: FencedPath, create?: boolean): Promise<{ readonly full: string; readonly scope: S }>;
  leafWritable(scope: S, full: string): Promise<void>;
  pinning<T>(full: string, run: () => Promise<T>): Promise<T>;
}

/** The fence's own steps (module level in `roots.ts`), handed in so no rule is spelled twice. */
export interface PieceSteps<S> {
  openFolderMaking(
    scope: S,
    full: string,
    mode: number,
    make: boolean,
  ): Promise<{ readonly folder: OpenedDirectory; readonly real: string; readonly created: readonly string[] }>;
  ancestorsToPersist(scope: S, created: readonly string[], leafFolder: string): readonly string[];
  syncChecked(scope: S, real: string): Promise<void>;
  refuseHeldName(scope: S, path: string): Promise<void>;
  folderWork(scope: S, folder: OpenedDirectory, real: string): PieceWork;
  refuse(reason: RootRefusal): never;
  errnoOf(error: unknown): string | undefined;
}

/**
 * A root's {@link RootPieces}: the temp is made private and exclusive through the checked folder's descriptor, written
 * and read only through a descriptor opened below that folder (`O_NOFOLLOW`), and moved onto its name with the
 * kernel's no-replace rename on the two held folders. Nothing here follows a link, and the same fence rules as
 * `publish` apply because the folders and names come from the same checks. Everything of the file lives on disk: the
 * only thing held between two calls is nothing, so a restart of the daemon loses no state of this file.
 */
export function rootPieces<S extends { readonly fs: HostFs }>(local: PieceLocal<S>, steps: PieceSteps<S>): RootPieces {
  const { refuse } = steps;
  const deps: PieceDeps<S> = {
    reach: async (path, create) => {
      if (!local.takesPieces) refuse('read_only');
      local.writable();
      local.gate(path, 'file');
      const reached = await local.realParent(path, create);
      await local.leafWritable(reached.scope, reached.full);
      return reached;
    },
    folder: async (scope, full, make) => await steps.openFolderMaking(scope, full, 0o700, make),
    persist: async (scope, created, real) => {
      for (const directory of steps.ancestorsToPersist(scope, created, real)) await steps.syncChecked(scope, directory);
    },
    heldName: steps.refuseHeldName,
    work: steps.folderWork,
    pinning: local.pinning,
    refuse,
    errno: steps.errnoOf,
    join,
  };
  const plain = (found: FileIdentity): void => {
    if (found.kind !== 'file' || found.links !== 1) refuse('changed');
  };
  /** The temp opened to write; a folder or a name that reaches no descriptor is refused, never worked around. */
  const openPart = async (folder: OpenedDirectory, leaf: string): Promise<OpenedPiece | undefined> => {
    if (folder.openPiece === undefined) return refuse('no_descriptor_reach');
    try {
      return await folder.openPiece(leaf);
    } catch (error) {
      switch (deps.errno(error)) {
        case 'ENOENT':
          return undefined;
        case 'ELOOP':
        case 'ENOTDIR':
          return refuse('link_escape');
        case 'ENOSYS':
          return refuse('no_descriptor_reach');
        default:
          throw error;
      }
    }
  };
  // A folder that is not there is refused `outside` by the checked walk: for a look or a give-up that is "nothing held".
  const missingFolder = (error: unknown): boolean => error instanceof RootError && error.refusal === 'outside';
  return {
    begin: async part => {
      const { full, scope } = await deps.reach(part, true);
      return await deps.pinning(full, async () => {
        const { folder, real, created } = await deps.folder(scope, dirname(full), true);
        try {
          await deps.heldName(scope, deps.join(real, basename(full)));
          await deps.persist(scope, created, real);
          try {
            const made = await deps.work(scope, folder, real).create(basename(full), new Uint8Array(0), 0o600);
            plain(made);
          } catch (error) {
            if (deps.errno(error) === 'EEXIST') return { outcome: 'exists' } as const;
            throw error;
          }
          await folder.sync();
          return { outcome: 'begun' } as const;
        } finally {
          await folder.close();
        }
      });
    },
    write: async (part, offset, bytes) => {
      if (!Number.isSafeInteger(offset) || offset < 0) return refuse('outside');
      const { full, scope } = await deps.reach(part, false);
      const { folder } = await deps.folder(scope, dirname(full), false);
      try {
        const file = await openPart(folder, basename(full));
        if (file === undefined) return refuse('changed');
        try {
          plain(await file.stat());
          const size = (await file.stat()).size;
          if (offset > size) return refuse('changed');
          await file.writeAt(offset, bytes);
          return { size: Math.max(size, offset + bytes.length) };
        } finally {
          await file.close();
        }
      } finally {
        await folder.close();
      }
    },
    held: async part => {
      let held: Awaited<ReturnType<PieceDeps<S>['folder']>>;
      let reached: Awaited<ReturnType<PieceDeps<S>['reach']>>;
      try {
        reached = await deps.reach(part, false);
        held = await deps.folder(reached.scope, dirname(reached.full), false);
      } catch (error) {
        if (missingFolder(error)) return undefined;
        throw error;
      }
      try {
        const file = await openPart(held.folder, basename(reached.full));
        if (file === undefined) return undefined;
        try {
          plain(await file.stat());
          return { size: (await file.stat()).size };
        } finally {
          await file.close();
        }
      } finally {
        await held.folder.close();
      }
    },
    finish: async (part, to, expect) => {
      const { full: from, scope } = await deps.reach(part, false);
      const target = await deps.reach(to, true);
      return await deps.pinning(target.full, async () => {
        const source = await deps.folder(scope, dirname(from), false);
        try {
          const file = await openPart(source.folder, basename(from));
          if (file === undefined) return refuse('changed');
          try {
            plain(await file.stat());
            if ((await file.stat()).size !== expect.size) return refuse('changed');
            const hash = createHash('sha256');
            for (let offset = 0; offset < expect.size; offset += HASH_WINDOW_BYTES) {
              const window = await file.readAt(offset, Math.min(HASH_WINDOW_BYTES, expect.size - offset));
              if (window.length === 0) return refuse('changed');
              hash.update(window);
            }
            if (hash.digest('hex') !== expect.sha256) return refuse('changed');
            await file.sync();
          } finally {
            await file.close();
          }
          const place = await deps.folder(target.scope, dirname(target.full), true);
          try {
            await deps.heldName(target.scope, deps.join(place.real, basename(target.full)));
            await deps.persist(target.scope, place.created, place.real);
            if (source.folder.renameNoReplace === undefined) return refuse('no_descriptor_reach');
            try {
              await source.folder.renameNoReplace(basename(from), place.folder, basename(target.full));
            } catch (error) {
              if (deps.errno(error) === 'EEXIST') return { outcome: 'exists' } as const;
              if (deps.errno(error) === 'EINVAL') return refuse('no_descriptor_reach');
              throw error;
            }
            await place.folder.sync();
            await source.folder.sync();
            return { outcome: 'published' } as const;
          } finally {
            await place.folder.close();
          }
        } finally {
          await source.folder.close();
        }
      });
    },
    abandon: async part => {
      let held: Awaited<ReturnType<PieceDeps<S>['folder']>>;
      let reached: Awaited<ReturnType<PieceDeps<S>['reach']>>;
      try {
        reached = await deps.reach(part, false);
        held = await deps.folder(reached.scope, dirname(reached.full), false);
      } catch (error) {
        if (missingFolder(error)) return;
        throw error;
      }
      try {
        try {
          await deps.work(reached.scope, held.folder, held.real).drop(basename(reached.full));
        } catch (error) {
          if (deps.errno(error) === 'ENOENT') return;
          throw error;
        }
        await held.folder.sync();
      } finally {
        await held.folder.close();
      }
    },
  };
}
