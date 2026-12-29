/**
 * WHETHER A DELETE LOSES WORK: git is asked what it has not kept beneath a path. What a build makes again is nothing lost, though git ignores it;
 * a key or a database that git ignores is. No answer in time is no.
 */
import { lstat, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isBuilt, isPrecious, UNKNOWN } from '../lib/places.ts';
import { DEEP, front, isPattern } from '../lib/pattern.ts';
import { git } from './repository.ts';

/** The most names looked at in folders git ignores, and the most repositories inside the path. */
const MAX_NAMES = 5_000;
const MAX_REPOSITORIES = 20;

/** Whether git holds every change to the files it knows in the work tree at `folder`. */
export async function changesKept(folder: string): Promise<boolean> {
  return (await git(folder, ['status', '--porcelain', '--untracked-files=no'])) === '';
}

/**
 * The files of these with something in them that git does not hold: a change to one it knows, or one it was never given. What git was told to
 * ignore is not named. `undefined` without an answer.
 */
export async function notHeld(paths: readonly string[]): Promise<ReadonlyMap<string, 'changed' | 'new'> | undefined> {
  const [first] = paths;
  if (first === undefined) return new Map();
  const { base } = knownPart(first);
  const there = await stat(base).catch(() => undefined);
  const folder = there?.isDirectory() === true ? base : dirname(base);
  const root = await git(folder, ['rev-parse', '--show-toplevel']);
  if (root === undefined) return undefined;
  const said = await git(folder, [
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=all',
    '--',
    ...paths,
  ]);
  if (said === undefined) return undefined;
  return new Map(standing(said).map(line => [join(root, line.slice(3)), line.startsWith('??') ? 'new' : 'changed']));
}

/**
 * Whether what is committed in the repository at `root` stands elsewhere too. A worktree keeps nothing itself (its `.git` is a file); a repository of
 * its own takes the commits no remote has, and its stash, with it.
 */
async function isElsewhere(root: string): Promise<boolean> {
  const own = await stat(join(root, '.git')).catch(() => undefined);
  if (own === undefined) return false;
  if (!own.isDirectory()) return true;
  return (
    (await git(root, ['rev-list', '-n', '1', '--branches', '--glob=refs/stas[h]', '--not', '--remotes', '--'])) === ''
  );
}

/** The first folder of the path whose name is known whole. */
function knownPart(path: string): { readonly base: string; readonly whole: boolean } {
  const [known = path] = path.split(new RegExp(`/[^/]*${UNKNOWN}`, 'u'));
  const base = front(known);
  return { base: base === '' ? '/' : base, whole: base === path };
}

/** The lines of `git status -z` whose file still stands: what is gone cannot be lost again. */
const standing = (said: string): readonly string[] =>
  said.split('\0').filter(line => line !== '' && line[1] !== 'D' && !line.startsWith('D '));

/** Whether a folder by the name of one a build makes holds no change to a file git knows: those a build does not make again. */
export async function onlyBuilt(path: string, folder: string): Promise<boolean> {
  const { base, whole } = knownPart(path);
  const from = whole ? dirname(base) : base;
  const root = await git(from, ['rev-parse', '--show-toplevel']);
  // Without git every file in there is only what the build made.
  if (root === undefined) return true;
  const args = ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--'];
  const said = await git(from, [...args, base]);
  return said !== undefined && standing(said).every(line => !isBuilt(join(root, line.slice(3)), folder));
}

export class Loss {
  #names = 0;
  /** Repositories and worktrees that lie beneath the path. */
  readonly inside: string[] = [];

  /** `isMine`: this ferret made it, so it knows what it takes away. */
  constructor(private readonly isMine: (path: string) => boolean) {}

  /** Whether removing the path loses nothing that cannot be got back. `whole`: the repository that begins there goes with it. */
  async none(asked: string, whole = true): Promise<boolean> {
    // Git reads `*` over folders too.
    const path = asked.replaceAll(`/${DEEP}/`, '/*').replaceAll('/**/', '/*');
    if (!isPattern(path) && this.isMine(path)) return true;
    const { base, whole: isKnown } = knownPart(path);
    const there = await lstat(base).catch((error: NodeJS.ErrnoException) => error.code);
    if (there === 'ENOENT' || there === 'ENOTDIR') return true;
    if (there === undefined || typeof there === 'string') return false;
    // A link is only a name: what it leads to stays.
    if (isKnown && there.isSymbolicLink()) return true;
    const folder = there.isDirectory() ? base : dirname(base);
    const root = await git(folder, ['rev-parse', '--show-toplevel']);
    if (root === undefined) return false;
    if (whole && isKnown && root === base && !(await isElsewhere(root))) return false;
    const args = ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching', '--'];
    // It reads a pattern for the whole of a name: what lies in a folder that it finds is named beside it.
    const said = await git(folder, [
      ...args,
      ...(path.includes(UNKNOWN) ? [base] : isPattern(path) ? [path, `${path}/*`] : [path]),
    ]);
    if (said === undefined) return false;
    for (const line of standing(said)) {
      const file = join(root, line.slice(3)).replace(/\/$/u, '');
      if (this.isMine(file)) continue;
      const isNew = line.startsWith('??') || line.startsWith('!!');
      if (isNew && isBuilt(file, root)) continue;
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
