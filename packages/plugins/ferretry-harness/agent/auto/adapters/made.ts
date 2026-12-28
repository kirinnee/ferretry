/**
 * WHAT THIS FERRET MADE. In the folders for things thrown away every program and every other ferret of this computer keeps its things there
 * too, so a name in `/tmp` says nothing of whose it is: only what this ferret was seen to make may go without a question. Kept for as long as
 * the agent runs; after a restart it is asked.
 */
import { lstat, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { front, isPattern, touches } from '../lib/pattern.ts';
import { isUnknown, UNKNOWN, within } from '../lib/places.ts';
import { names } from './patterns.ts';

/** The most names remembered. */
const MAX_MADE = 5_000;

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

/**
 * Where a thing lands that is moved to `to`: in the folder of that name when one stands there or this command makes it, else at the name itself.
 * `strays`: what this very command moved before, for the disk does not know of it yet.
 */
export async function landsAt(
  from: string,
  to: string,
  makes: ReadonlySet<string>,
  strays: ReadonlySet<string>,
): Promise<readonly string[]> {
  // A folder that is written as a pattern: each one it finds.
  if (isPattern(to)) {
    const folders = (await names(to)) ?? [];
    const inEach = await Promise.all(folders.map(each => landsIn(from, each, makes, strays)));
    return folders.length === 0 ? [to] : inEach.flat();
  }
  return await landsIn(from, to, makes, strays);
}

async function landsIn(
  from: string,
  to: string,
  makes: ReadonlySet<string>,
  strays: ReadonlySet<string>,
): Promise<readonly string[]> {
  const isFolder = makes.has(to) || (await stat(to).catch(() => undefined))?.isDirectory() === true;
  if (!isFolder) return [to];
  const isOne = !isPattern(from) && !from.includes(UNKNOWN);
  const all = isOne ? [from] : await names(from);
  // Nobody knows which: whatever lies there.
  if (all === undefined || all.length === 0) return [to];
  const depth = from.split('/').length;
  const before = isOne ? [] : [...strays].filter(stray => touches(from, [stray]));
  return [...all, ...before.map(stray => stray.split('/').slice(0, depth).join('/'))].map(
    each => `${to}/${basename(each)}`,
  );
}

/** Whether a name goes when the path does, or may go when that is a pattern. */
export const isGoneWith = (name: string, path: string): boolean =>
  within(name, path) || (isPattern(path) && name.split('/').length >= path.split('/').length && touches(path, [name]));

/** What it made, and what came to lie among it that is not its own. */
export class Made {
  readonly #paths = new Set<string>();
  /** Whether each was seen to lie there: a command that was let go may not have run yet, or may have failed. */
  readonly #strays = new Map<string, boolean>();
  /** More came than it can keep in mind. */
  #isFull = false;

  add(paths: Iterable<string>, strays: Iterable<string> = []): void {
    for (const path of paths) if (this.#paths.size < MAX_MADE) this.#paths.add(path);
    for (const stray of strays) {
      // What cannot be kept in mind makes the folder it lies in no longer the ferret's own.
      if (this.#strays.has(stray)) continue;
      if (this.#strays.size < MAX_MADE) this.#strays.set(stray, false);
      else {
        this.#isFull = true;
        for (const path of this.#paths) if (within(stray, path)) this.#paths.delete(path);
      }
    }
  }

  /** It was removed or moved away: the next of that name may be somebody else's. */
  forget(path: string): void {
    for (const made of this.#paths) if (isGoneWith(made, path)) this.#paths.delete(made);
  }

  /** What is another's is forgotten when the disk says it is gone, never by the words of a command. */
  async looksAgain(): Promise<void> {
    for (const [stray, wasThere] of this.#strays)
      if (await isThere(stray)) this.#strays.set(stray, true);
      else if (wasThere) this.#strays.delete(stray);
  }

  /** Whether something that is not the ferret's own may lie there. */
  strayed(path: string): boolean {
    return this.#isFull || touches(path, this.#strays.keys());
  }

  /**
   * Whether this ferret made it, or a folder it lies in, and nothing in it is another's. Of a pattern only the folder says so: what it finds may be
   * anybody's. `isName`: the text is a name on the disk, though it may look like a pattern.
   */
  covers(path: string, isName = false, now: ReadonlySet<string> = new Set()): boolean {
    const at = isName ? path : front(path);
    return [...this.#paths, ...now].some(made => within(at, made)) && !touches(path, this.#strays.keys(), isName);
  }

  /** Whether removing the path takes only what this ferret made (`now`: with the very command that removes it), or nothing at all. */
  async holds(path: string, now: ReadonlySet<string>): Promise<boolean> {
    if (this.covers(path, false, now)) return true;
    if (path.includes(UNKNOWN)) return false;
    if (!isPattern(path)) return !(await isThere(path));
    const found = await names(path);
    return found?.every(name => this.covers(name, true, now)) === true;
  }
}
