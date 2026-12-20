import type { TempFolderFacts, WorkFolderFacts } from './leftovers.ts';

/** The capabilities warden supervision needs from the outside world. Every one
 *  is declared here and implemented in `adapters/`. */

export interface WardenFileInfo {
  readonly path: string;
  readonly mtimeMs: number;
}

/** The filesystem surface the report reader uses. Both reads answer with
 *  `undefined`/empty for a missing path rather than throwing: a state home that
 *  has never run a warden is a normal, empty situation, not an error. */
export interface WardenReportFileSystem {
  /** Files directly inside `directory`, with their modification times. Empty
   *  when the directory does not exist. */
  listFiles(directory: string): Promise<readonly WardenFileInfo[]>;
  /** File text, or `undefined` when the file does not exist. */
  readText(path: string): Promise<string | undefined>;
  /**
   * Persist one report artefact atomically, creating its parent directory with
   * owner-only permissions when this is the first warden sweep in a state home.
   */
  writeTextAtomic(path: string, text: string): Promise<void>;
}

/** One folder in the 7-day trash. */
export interface WardenTrashEntry {
  /** The trash's own name for it: what `restore` and `purge` are given. */
  readonly id: string;
  /** Where the folder lived, and where `restore` puts it back. */
  readonly originalPath: string;
  readonly kind: 'work' | 'temp';
  /** When it was moved, ISO: the 7 days run from here. */
  readonly trashedAt: string;
  /** The sentence that says why it was moved, kept with it so a person restoring it can read it. */
  readonly because: string;
}

/**
 * The trash, over the filesystem. `move` is a rename, never a copy and never a delete: the folder's bytes are exactly
 * where they were, under a new name, until `purge` removes them. An implementation puts the trash on the same
 * filesystem as what it holds, so a move cannot half-copy; one that cannot rename refuses.
 */
export interface WardenTrashPort {
  move(path: string, entry: Omit<WardenTrashEntry, 'id'>): Promise<WardenTrashEntry>;
  list(): Promise<readonly WardenTrashEntry[]>;
  /** Removes a trashed folder for good. Called only for an entry that stayed its 7 days. */
  purge(id: string): Promise<void>;
  /** Puts it back where it was. `path-taken`: something is there now, and nothing moved. */
  restore(id: string): Promise<'restored' | 'path-taken' | 'missing'>;
}

/** What the guard reads about the disk and the folders it may clear. Every read may fail; the guard fails closed. */
export interface WardenFolderPort {
  /** The fraction of the disk the daemon's own home and work folders live on that is free, 0..1. */
  freeFraction(): Promise<number | undefined>;
  /** Every work folder a ferret worked in that this machine still has, as Ferrets' worktree registry names them. */
  workFolders(): Promise<readonly WorkFolderFacts[]>;
  /** One folder read again, right now, with nothing cached: the read a move is decided on. `undefined`: gone. */
  inspectWorkFolder(path: string): Promise<WorkFolderFacts | undefined>;
  /** Ferretry's own temp and test folders (and only those), as the port recognises them by Ferretry's naming. */
  tempFolders(): Promise<readonly TempFolderFacts[]>;
  inspectTempFolder(path: string): Promise<TempFolderFacts | undefined>;
}
