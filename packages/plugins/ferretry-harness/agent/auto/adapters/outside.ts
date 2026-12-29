/**
 * WHAT THIS FERRET MADE OUTSIDE ITS FOLDER after a person said yes: a clone, a new folder in another project. It goes on working in there without
 * the same question again. Only what was not there before the command and stands there after it, for as long as it is that very thing: what is
 * gone, or was made anew by somebody, is asked about. Kept for as long as the agent runs.
 */
import { lstat } from 'node:fs/promises';
import { really } from './disk.ts';
import { newPiece } from './made.ts';

const MAX_OUTSIDE = 200;

/** Which thing it is, not what is in it. */
const which = async (path: string): Promise<string | undefined> => {
  const there = await lstat(path).catch(() => undefined);
  return there === undefined ? undefined : `${there.dev} ${there.ino}`;
};

export class Outside {
  readonly #made = new Map<string, string>();
  #hoped: readonly string[] = [];

  get paths(): readonly string[] {
    return [...this.#made.keys()];
  }

  /** A person said yes to a command that writes these: which of them it would make is known only before it runs. */
  async hopes(paths: readonly string[]): Promise<void> {
    const places = await Promise.all(paths.map(really));
    const pieces = await Promise.all(places.map(async at => (at === undefined ? undefined : await newPiece(at, ''))));
    this.#hoped = [...new Set(pieces.filter(each => each !== undefined))];
  }

  /** The command has ended: what it made of them. */
  async ended(): Promise<readonly string[]> {
    const hoped = this.#hoped;
    this.#hoped = [];
    const made: string[] = [];
    for (const path of hoped) {
      const thing = await which(path);
      if (thing === undefined || this.#made.size >= MAX_OUTSIDE) continue;
      this.#made.set(path, thing);
      made.push(path);
    }
    return made;
  }

  /** Before the next command: lets go of what is no longer that thing, and names it. */
  async looksAgain(): Promise<readonly string[]> {
    const gone: string[] = [];
    for (const [path, thing] of this.#made)
      if ((await which(path)) !== thing) {
        this.#made.delete(path);
        gone.push(path);
      }
    return gone;
  }
}
