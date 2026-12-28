/**
 * WHAT THIS FERRET MADE. In the folders for things thrown away every program and every other ferret of this computer keeps its things there
 * too, so a name in `/tmp` says nothing of whose it is: only what this ferret was seen to make may go without a question. Kept for as long as
 * the agent runs; after a restart it is asked.
 */
import { lstat, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { isUnknown, UNKNOWN, within } from '../lib/places.ts';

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
    if (isUnknown(piece)) return undefined;
    if (!(await isThere(at))) return at;
  }
  return undefined;
}

/** Where a thing lands that is moved to `to`: in the folder of that name when one stands there or this command makes it, else at the name itself. */
export async function landsAt(from: string, to: string, makes: ReadonlySet<string>): Promise<string> {
  const isFolder = makes.has(to) || (await stat(to).catch(() => undefined))?.isDirectory() === true;
  const name = basename(from);
  // Of several names nobody knows which: the whole folder.
  return !isFolder || /[*?[{]/u.test(name) || name.includes(UNKNOWN) ? to : `${to}/${name}`;
}

/** Whether one piece of a path that may be a pattern can be that name. */
const isPiece = (piece: string, name: string): boolean =>
  piece === name || /\*\*|[{}]/u.test(piece) || isUnknown(piece) || isUnknown(name) || new Bun.Glob(piece).match(name);

/** Whether the path, or what a pattern can mean, is one of those, lies in one, or holds one. */
export const touches = (path: string, strays: Iterable<string>): boolean => {
  const pieces = path.split('/');
  return [...strays].some(stray => {
    const names = stray.split('/').slice(0, pieces.length);
    const deep = pieces.findIndex(piece => piece.includes('**'));
    return names.every((name, at) => (deep !== -1 && at >= deep) || isPiece(pieces[at] as string, name));
  });
};

/** What it made, and what came to lie among it that is not its own. */
export class Made {
  readonly #paths = new Set<string>();
  readonly #strays = new Set<string>();

  add(paths: Iterable<string>, strays: Iterable<string> = []): void {
    for (const path of paths) if (this.#paths.size < MAX_MADE) this.#paths.add(path);
    for (const stray of strays) {
      // What cannot be kept in mind makes the folder it lies in no longer the ferret's own.
      if (this.#strays.size < MAX_MADE) this.#strays.add(stray);
      else for (const path of this.#paths) if (within(stray, path)) this.#paths.delete(path);
    }
  }

  /** It was removed or moved away: the next of that name may be somebody else's. */
  forget(path: string): void {
    this.#paths.delete(path);
    for (const stray of this.#strays) if (within(stray, path)) this.#strays.delete(stray);
  }

  /** Whether this ferret made it, or a folder it lies in, and nothing in it is another's. */
  covers(path: string): boolean {
    return [...this.#paths].some(made => within(path, made)) && !touches(path, this.#strays);
  }

  /** Whether removing the path takes only what this ferret made (`now`: with the very command that removes it), or nothing at all. */
  async holds(path: string, folder: string, now: ReadonlySet<string>): Promise<boolean> {
    const isMade = (at: string): boolean =>
      this.covers(at) || ([...now].some(made => within(at, made)) && !touches(at, this.#strays));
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
