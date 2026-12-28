/**
 * WHAT THIS FERRET MADE. In the folders for things thrown away every program and every other ferret of this computer keeps its things there
 * too, so a name in `/tmp` says nothing of whose it is: only what this ferret was seen to make may go without a question. Kept for as long as
 * the agent runs; after a restart it is asked.
 */
import { lstat } from 'node:fs/promises';
import { UNKNOWN, within } from '../lib/places.ts';

/** The most names remembered, and the most a pattern may stand for. */
const MAX_MADE = 5_000;
const MAX_MATCHES = 400;

export const isThere = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // What cannot be looked at is there.
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
};

/** The first piece of the path below `folder` that is not there yet: writing the path makes it. */
export async function newPiece(path: string, folder: string): Promise<string | undefined> {
  let at = folder;
  for (const piece of path.slice(folder.length).split('/')) {
    if (piece === '') continue;
    at = `${at}/${piece}`;
    // A name of which nothing is known could be any name.
    if (piece.replaceAll(UNKNOWN, '') === '') return undefined;
    if (!(await isThere(at))) return at;
  }
  return undefined;
}

export class Made {
  readonly #paths = new Set<string>();

  add(paths: Iterable<string>): void {
    for (const path of paths) if (this.#paths.size < MAX_MADE) this.#paths.add(path);
  }

  /** It was removed: the next of that name may be somebody else's. */
  forget(path: string): void {
    this.#paths.delete(path);
  }

  /** Whether this ferret made it, or a folder it lies in. */
  covers(path: string): boolean {
    return [...this.#paths].some(made => within(path, made));
  }

  /** Whether removing the path takes only what this ferret made (`now`: with the very command that removes it), or nothing at all. */
  async holds(path: string, folder: string, now: ReadonlySet<string>): Promise<boolean> {
    const known = [...this.#paths, ...now];
    const isMade = (at: string): boolean => known.some(made => within(at, made));
    if (isMade(path)) return true;
    if (path.includes(UNKNOWN)) return false;
    if (!/[*?[{]/u.test(path)) return !(await isThere(path));
    if (path.includes('**')) return false;
    let seen = 0;
    const pattern = new Bun.Glob(path.slice(folder.length + 1));
    for await (const match of pattern.scan({ cwd: folder, dot: true, onlyFiles: false })) {
      seen += 1;
      if (seen > MAX_MATCHES || !isMade(`${folder}/${match}`)) return false;
    }
    return true;
  }
}
