import type { RootHandle } from '@ferretry/kernel/contract';
import type { ScratchFolders } from '../lib/scratch-folders.ts';

/** Bind the current kernel surface; trashRename is optional only in partial kernel test doubles. */
export const rootAsFolders = (root: RootHandle): ScratchFolders => ({
  resolve: relative => root.resolve(relative),
  list: at => root.list(at),
  lstat: at => root.lstat(at),
  fileIdentity: at => root.fileIdentity(at),
  makeDirectory: (at, options) => root.makeDirectory(at, options),
  syncDirectory: (at, options) => root.syncDirectory(at, options),
  remove: (at, options) => root.remove(at, options),
  trashRename: (...args) => root.trashRename!(...args),
});
