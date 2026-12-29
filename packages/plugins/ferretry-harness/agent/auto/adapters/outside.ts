/**
 * WHAT THIS FERRET MADE OUTSIDE ITS FOLDER after a person said yes: a new folder in another project, a clone. In there it goes on making new things
 * without the same question. A person or another ferret works in that project too, so writing over a thing or removing it goes only for what a
 * command of this ferret named and made, thing by thing, for as long as it is as that command left it; a folder only when all in it is so. Kept
 * for as long as the agent runs.
 */
import { lstat, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isPattern } from '../lib/pattern.ts';
import { isUnknown, within } from '../lib/places.ts';
import { really } from './disk.ts';
import { isThere } from './made.ts';
import { names } from './patterns.ts';

/** The most things remembered, and the most looked at in one folder. */
const MAX_NAMED = 2_000;

/**
 * Which thing it is. A disk gives the number of a removed file to the next one, so the time of its birth stands beside it; a file is another one
 * when somebody wrote into it, a folder is not. `undefined`: not there, or a disk that does not say.
 */
const which = async (path: string): Promise<string | undefined> => {
  const there = await lstat(path, { bigint: true }).catch(() => undefined);
  if (there === undefined || there.birthtimeNs === 0n) return undefined;
  const thing = `${there.dev} ${there.ino} ${there.birthtimeNs}`;
  return there.isDirectory() ? thing : `${thing} ${there.size} ${there.mtimeNs}`;
};

export class Outside {
  readonly #named = new Map<string, string>();
  #hoped: readonly string[] = [];

  /** The outermost of them. */
  get paths(): readonly string[] {
    return [...this.#named.keys()].filter(path => !this.#named.has(dirname(path)));
  }

  holds(path: string): boolean {
    return this.paths.some(each => within(path, each));
  }

  /** A command that writes these is let go: which of them it would make is known only before it runs. */
  async hopes(paths: readonly string[]): Promise<void> {
    const hoped = new Set<string>();
    for (const path of paths) {
      const at = isPattern(path) ? undefined : await really(path);
      if (at === undefined) continue;
      if (this.#named.has(at)) hoped.add(at);
      for (let each = at; !(await isThere(each)); each = dirname(each)) {
        if (isUnknown(each.slice(each.lastIndexOf('/') + 1))) break;
        hoped.add(each);
      }
    }
    this.#hoped = [...hoped];
  }

  /** The command has ended: what it made of them. */
  async ended(): Promise<void> {
    const hoped = this.#hoped;
    this.#hoped = [];
    for (const path of hoped) {
      const thing = await which(path);
      if (thing === undefined) this.#named.delete(path);
      else if (this.#named.size < MAX_NAMED || this.#named.has(path)) this.#named.set(path, thing);
    }
  }

  /** Before the next command: lets go of what is no longer as it was left. */
  async looksAgain(): Promise<void> {
    this.#hoped = [];
    for (const [path, thing] of this.#named) if ((await which(path)) !== thing) this.#named.delete(path);
  }

  /** Whether nothing of anybody else is written over, moved or removed with it. */
  async isFree(path: string): Promise<boolean> {
    const found = isPattern(path) ? await names(path) : [path];
    if (found === undefined) return false;
    for (const each of found) if ((await isThere(each)) && !(await this.#isAllNamed(each))) return false;
    return true;
  }

  async #isAllNamed(path: string): Promise<boolean> {
    const open = [path];
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      if (!this.#named.has(at)) return false;
      if ((await lstat(at).catch(() => undefined))?.isDirectory() !== true) continue;
      const inside = await readdir(at).catch(() => undefined);
      if (inside === undefined) return false;
      for (const name of inside) open.push(`${at}/${name}`);
    }
    return true;
  }
}
