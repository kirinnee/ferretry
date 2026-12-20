import type { RootHandle, FencedPath, FolderRefusal } from '@ferretry/kernel/contract';
import type { Instant, Result } from '@ferretry/std';

export interface ScratchLstat {
  readonly kind: 'file' | 'directory' | 'symlink' | 'other';
  readonly size: number;
  readonly modified: Instant;
}

/** Current, no-follow root capabilities. Missing methods are not an older-host mode. */
export interface ScratchFolders {
  resolve(relative: string): Result<FencedPath, FolderRefusal>;
  list(path: FencedPath): Promise<readonly string[]>;
  lstat(path: FencedPath): Promise<ScratchLstat | undefined>;
  fileIdentity: RootHandle['fileIdentity'];
  makeDirectory: RootHandle['makeDirectory'];
  syncDirectory: RootHandle['syncDirectory'];
  remove: RootHandle['remove'];
  trashRename: NonNullable<RootHandle['trashRename']>;
}
