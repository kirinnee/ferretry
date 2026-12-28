/**
 * WHAT A PATTERN CAN MEAN on the disk: `src/*.ts`, `app/[id].tsx`. The shell takes it apart, so a text says neither which names it finds nor
 * whether one of them is a link that leads elsewhere.
 */
import { lstat, readdir } from 'node:fs/promises';
import { isUnknown, UNKNOWN } from '../lib/places.ts';

/** The most names a pattern may stand for, and the most looked at to find them. */
const MAX_MATCHES = 400;
const MAX_LOOKED_AT = 20_000;

/** What is written in a way that is not known here (`**`, `[[:digit:]]`, `@(a|b)`, a backslash): it may be any name. */
const isAny = (piece: string): boolean => /\*\*|\[[:.=]|\\|[@?+*!]\(|^!/u.test(piece);

/** Whether the text can be a pattern. It may as well be the very name: `app/[id].tsx`. */
export const isPattern = (path: string): boolean => /[*?[{]/u.test(path);

/** Nothing is there, or only a link in a circle. */
const isGone = (error: unknown): boolean =>
  /^(?:ENOENT|ENOTDIR|ELOOP)$/u.test((error as NodeJS.ErrnoException).code ?? '');

/**
 * The names on the disk now that a pattern may mean, and the very name when it stands there: the shell takes a pattern that finds nothing as it is
 * written. `undefined` when that cannot be told: a way to write a pattern that is not known here, too many names, a folder that may not be read.
 */
export async function names(pattern: string): Promise<readonly string[] | undefined> {
  if (pattern.includes(UNKNOWN) || pattern.split('/').some(isAny)) return undefined;
  let found: readonly string[] = [''];
  let looked = 0;
  for (const piece of pattern.split('/').filter(each => each !== '')) {
    if (!isPattern(piece)) {
      found = found.map(folder => `${folder}/${piece}`);
      continue;
    }
    const glob = new Bun.Glob(piece);
    const next: string[] = [];
    for (const folder of found) {
      const inside = await readdir(folder === '' ? '/' : folder).catch((error: unknown) =>
        isGone(error) ? [] : undefined,
      );
      if (inside === undefined) return undefined;
      looked += inside.length;
      for (const name of inside) if (name === piece || glob.match(name)) next.push(`${folder}/${name}`);
      if (looked > MAX_LOOKED_AT || next.length > MAX_MATCHES) return undefined;
    }
    found = next;
  }
  const standing: string[] = [];
  for (const each of found)
    if (
      await lstat(each).then(
        () => true,
        error => !isGone(error),
      )
    )
      standing.push(each);
  return standing;
}

/** Whether one piece of a path that may be a pattern can be that name. */
const isPiece = (piece: string, name: string): boolean =>
  piece === name ||
  isAny(piece) ||
  /[{}]/u.test(piece) ||
  isUnknown(piece) ||
  isUnknown(name) ||
  new Bun.Glob(piece).match(name);

/** Whether the path, or what a pattern can mean, is one of those, lies in one, or holds one. */
export const touches = (path: string, strays: Iterable<string>): boolean => {
  const pieces = path.split('/');
  return [...strays].some(stray => {
    const names = stray.split('/').slice(0, pieces.length);
    const deep = pieces.findIndex(piece => piece.includes('**'));
    return names.every((name, at) => (deep !== -1 && at >= deep) || isPiece(pieces[at] as string, name));
  });
};

/**
 * The links that a pattern of too many names, or of any depth, may find: looked for below its part without a sign. What programs keep for
 * themselves is passed over unless the pattern names it. `undefined` when there is too much to look at.
 */
export async function linksIn(pattern: string): Promise<readonly string[] | undefined> {
  const pieces = pattern.split('/');
  const links: string[] = [];
  let looked = 0;
  const folders = [pieces.slice(0, pieces.findIndex(isPattern)).join('/')];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    // What may not be read is not found by a pattern either.
    for (const each of await readdir(folder === '' ? '/' : folder, { withFileTypes: true }).catch(() => [])) {
      looked += 1;
      if (looked > MAX_LOOKED_AT) return undefined;
      const at = `${folder}/${each.name}`;
      if (!each.isSymbolicLink() && !each.isDirectory()) continue;
      if (/^(?:node_modules|\.git)$/u.test(each.name) && !pieces.includes(each.name)) continue;
      if (!touches(pattern, [at])) continue;
      if (each.isSymbolicLink()) links.push(at);
      else if (at.split('/').length < pieces.length || pattern.includes('**')) folders.push(at);
    }
  }
  return links;
}
