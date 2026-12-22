import type { FencedPath } from '../bound.ts';

/** What the kernel read about ONE entry of a scratch folder, by looking at it and never following it. */
export interface ScratchEntry {
  readonly kind: 'directory' | 'file' | 'link' | 'other';
  readonly dev: bigint;
  readonly ino: bigint;
  /** The change time to the nanosecond: it moves on every write, rename, link or removal that touches the entry. */
  readonly ctimeNs: bigint;
  /** A link's own text (never resolved). */
  readonly target?: string;
}

/** One private folder; every name is relative to it, and nothing is written through a link it made. */
export interface ScratchDirectory {
  /** The folder, for a child's cwd or arguments. Gone after `close`. */
  readonly path: FencedPath;
  makeDirectory(rel: string, mode?: number): Promise<void>;
  /** Create only (refused when anything is at the name), with exactly `mode` (umask does not apply). */
  writeFile(rel: string, data: string | Uint8Array, mode?: number): Promise<void>;
  /** A link whose target is text, never followed here. */
  symlink(rel: string, target: string): Promise<void>;
  /**
   * The bytes of a file this folder holds, at most 1 MiB. The walk starts at the folder HELD open since it was made and
   * takes one name at a time without following a link, so a middle folder swapped for a link is refused, never followed;
   * a name that is not a regular file (a named pipe, a folder) is refused without waiting; the read stops at 1 MiB + 1 byte.
   */
  readFile(rel: string): Promise<Uint8Array>;
  /**
   * What `rel` is, looked at the same way (`''` is the folder itself, read from the held descriptor). A link is reported
   * as a link with its own text. Refuses a missing name. Linux only.
   */
  identify(rel: string): Promise<ScratchEntry>;
  /**
   * The names `rel` holds (`''` is the folder itself), read from the held descriptor one name at a time without following a link.
   * Refuses a name that is not a folder (a link included). Linux only.
   */
  list(rel: string): Promise<readonly string[]>;
  /**
   * `rel` (or the folder itself) named THROUGH the daemon's own descriptor of this folder, `/proc/<daemon pid>/fd/<n>/<rel>`:
   * a path that reaches this very folder whatever happens to its name or to any folder above it. Linux only (it throws
   * elsewhere). It stays valid until `close`; give a child of ours these paths, never `path`, when the child must not be
   * redirected by a rename.
   */
  anchored(rel?: string): FencedPath;
  /** Removes the folder and everything in it. */
  close(): Promise<void>;
}

export interface ScratchPort {
  open(): Promise<ScratchDirectory>;
}
