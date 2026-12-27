import { lstat, stat } from 'node:fs/promises';

/**
 * Whether the folder `path` is `folder`, or lies in it, ON THE DISK: two names of one folder (a home reached through a link) are one.
 * `..` is left to the system, which goes up from where a link leads, not from where it stands.
 */
export async function liesIn(path: string, folder: string): Promise<boolean> {
  const wanted = await stat(folder).catch(() => undefined);
  let at = path;
  let here = await stat(at).catch(() => undefined);
  while (wanted !== undefined && here !== undefined) {
    if (here.dev === wanted.dev && here.ino === wanted.ino) return true;
    at = `${at}/..`;
    const above = await stat(at).catch(() => undefined);
    // The root is its own parent.
    if (above?.dev === here.dev && above.ino === here.ino) return false;
    here = above;
  }
  return false;
}

/** Whether `path` itself is a symbolic link; nothing is followed or opened. */
export const isLink = async (path: string): Promise<boolean> =>
  await lstat(path).then(
    own => own.isSymbolicLink(),
    () => false,
  );

/**
 * Whether `path` is a regular file (a symbolic link counts when what it points at is one), decided WITHOUT opening it.
 *
 * Opening a FIFO for reading blocks until something opens the other end, so `fy gh` asks this before it reads a
 * `.git` file or a `HEAD`: a ferret can make either one a FIFO in its own folder, and a read would then hang the
 * verb for good. A name that is not there, a folder, a device, a socket or a link to any of them answers `false`.
 */
export async function isRegularFile(path: string): Promise<boolean> {
  try {
    const own = await lstat(path);
    if (own.isFile()) return true;
    // A link is followed, still without opening: `stat` never opens its target.
    return own.isSymbolicLink() && (await stat(path)).isFile();
  } catch {
    return false;
  }
}
