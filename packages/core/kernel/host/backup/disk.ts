/**
 * What the copy needs of a disk, named by what it does so a test can use a real folder and a failing one alike. The real
 * one is `../adapters/copy-disk.ts`. Every path is absolute; nothing here follows a link.
 */
/** A file another process has open. */
export interface HeldFile {
  readonly path: string;
  readonly pid: number;
  /** The program's own short name (`/proc/<pid>/comm`), or `a program` when it would not say. */
  readonly program: string;
}

export interface DiskEntry {
  /** Relative to the folder that was walked, forward slashes. */
  readonly path: string;
  readonly kind: 'file' | 'directory' | 'link' | 'other' | 'unreadable';
  readonly size: number;
}

export interface CopyDisk {
  /** The names in one folder (empty when it is not there). */
  list(path: string): Promise<readonly string[]>;
  /** Every entry below `root`, never following a link; a missing `root` is an empty list. */
  walk(root: string): Promise<readonly DiskEntry[]>;
  /** The size of a regular file, or `undefined` when there is none (a link or a folder is none). */
  fileSize(path: string): Promise<number | undefined>;
  /** Whether `path` exists (a link counts as there). */
  exists(path: string): Promise<boolean>;
  /** What `path` itself is, never following a link: `missing` when there is nothing. */
  kind(path: string): Promise<'file' | 'directory' | 'link' | 'other' | 'missing'>;
  readText(path: string, maxBytes: number): Promise<string | undefined>;
  /** The first `bytes` bytes of a regular file as text (less when it is shorter), or `undefined` when there is none. */
  readHead(path: string, bytes: number): Promise<string | undefined>;
  /** Makes ONE folder (and its missing parents) with exactly `mode`. */
  mkdirp(path: string, mode: number): Promise<void>;
  /** Copies `from` to the NEW file `to` with exactly `mode`: the source is opened without following a link, bytes go through in blocks, the file is synced. Refuses a destination that exists. */
  copyFile(from: string, to: string, mode: number): Promise<void>;
  /** Writes a NEW small file with exactly `mode` and syncs it. */
  writeNew(path: string, text: string, mode: number): Promise<void>;
  /** Replaces a small file of ours whole: a temporary name, sync, rename, sync of the folder. */
  writeAtomic(path: string, text: string, mode: number): Promise<void>;
  /** Syncs a folder's entries (a filesystem that cannot answers quietly). */
  syncFolder(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Removes a folder and everything below it, never following a link. */
  removeTree(path: string): Promise<void>;
  /** Bytes free for this user where `path` lives, or `undefined` when the disk would not say. */
  freeBytes(path: string): Promise<number | undefined>;
  /** Which program (name and process id) has which of `paths` open right now, or `undefined` when this host cannot tell. */
  heldOpen(paths: readonly string[]): Promise<readonly HeldFile[] | undefined>;
  /** Opens the database at `path` read-only and runs `PRAGMA quick_check`: `'ok'` or the first sentence it said. */
  checkDatabase(path: string): Promise<string>;
  /** The sha-256 of a worker program's bytes, or `undefined` when it cannot be read. */
  programDigest(url: URL): Promise<string | undefined>;
}
