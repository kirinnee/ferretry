/**
 * WHETHER A DELETE LOSES WORK: git is asked what it has not kept beneath a path. What a build makes again is nothing lost, though git ignores it;
 * a key or a database that git ignores is. No answer in time is no.
 */
import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isBuilt, isPrecious, UNKNOWN } from '../lib/places.ts';
import { git } from './repository.ts';

/** The most names looked at in folders git ignores, and the most repositories inside the path. */
const MAX_NAMES = 5_000;
const MAX_REPOSITORIES = 20;

/** Whether git holds every change to the files it knows in the work tree at `folder`. */
export async function changesKept(folder: string): Promise<boolean> {
  return (await git(folder, ['status', '--porcelain', '--untracked-files=no'])) === '';
}

export class Loss {
  #names = 0;
  /** Repositories and worktrees that lie beneath the path. */
  readonly inside: string[] = [];

  /** `isMine`: this ferret made it, so it knows what it takes away. */
  constructor(private readonly isMine: (path: string) => boolean) {}

  /** Whether removing the path loses nothing that cannot be got back. */
  async none(path: string): Promise<boolean> {
    if (this.isMine(path)) return true;
    const pieces = path.split('/');
    const at = pieces.findIndex(piece => /[*?[{]/u.test(piece) || piece.includes(UNKNOWN));
    const base = at === -1 ? path : pieces.slice(0, at).join('/') || '/';
    const there = await stat(base).catch((error: NodeJS.ErrnoException) => error.code);
    if (there === 'ENOENT' || there === 'ENOTDIR') return true;
    if (there === undefined || typeof there === 'string') return false;
    const folder = there.isDirectory() ? base : dirname(base);
    const root = await git(folder, ['rev-parse', '--show-toplevel']);
    if (root === undefined) return false;
    const args = ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching', '--'];
    const said = await git(folder, [...args, path.includes(UNKNOWN) ? base : path]);
    if (said === undefined) return false;
    for (const line of said.split('\0')) {
      if (line === '') continue;
      const file = join(root, line.slice(3)).replace(/\/$/u, '');
      if (this.isMine(file) || isBuilt(file, root)) continue;
      if (!line.startsWith('!!')) return false;
      // Git ignores a folder whole: what is asked for may lie in it, or it in what is asked for.
      if (!(await this.#ignored(file.length < base.length ? base : file, root))) return false;
    }
    return true;
  }

  async #ignored(path: string, root: string): Promise<boolean> {
    if (isPrecious(path)) return false;
    const names = await readdir(path, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => error.code);
    if (names === 'ENOTDIR' || names === 'ENOENT') return true;
    if (names === undefined || typeof names === 'string') return false;
    if (path !== root && names.some(each => each.name === '.git')) {
      this.inside.push(path);
      return this.inside.length <= MAX_REPOSITORIES && (await this.none(path));
    }
    for (const each of names) {
      this.#names += 1;
      if (this.#names > MAX_NAMES) return false;
      const at = join(path, each.name);
      if (isBuilt(at, root)) continue;
      if (each.isDirectory() ? !(await this.#ignored(at, root)) : isPrecious(at)) return false;
    }
    return true;
  }
}
