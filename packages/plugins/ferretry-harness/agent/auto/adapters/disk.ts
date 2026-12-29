/**
 * WHERE A PATH REALLY LIES: its links followed the way a program that opens it would, also when the last pieces are not there yet. The rules read
 * a path by its text; this says what the text leads to.
 */
import { readlink, realpath, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

const MAX_LINKS = 20;

/** The real path, or `undefined` when it cannot be told (links in a circle, a folder that may not be read). */
export async function really(path: string, links = 0): Promise<string | undefined> {
  if (!path.startsWith('/') || links > MAX_LINKS) return undefined;
  let at = '/';
  const pieces = path.split('/').filter(piece => piece !== '' && piece !== '.');
  for (const [index, piece] of pieces.entries()) {
    // What only the running shell knows has no place on the disk: the rest stays as it is written.
    if (/[*?[\u{E000}]/u.test(piece)) {
      const rest = pieces.slice(index);
      return rest.includes('..') ? undefined : `${at === '/' ? '' : at}/${rest.join('/')}`;
    }
    if (piece === '..') {
      at = dirname(at);
      continue;
    }
    const next = `${at === '/' ? '' : at}/${piece}`;
    try {
      at = await realpath(next);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return undefined;
      const to = await readlink(next).catch(() => undefined);
      // A link to something that is not there yet: writing through it makes that file.
      const led = to === undefined ? next : await really(to.startsWith('/') ? to : `${at}/${to}`, links + 1);
      if (led === undefined) return undefined;
      at = led;
    }
  }
  return at;
}

/** The real place of the name itself, when the act is on the name (a link that is removed stays a link). */
export async function reallyNamed(path: string): Promise<string | undefined> {
  const plain = path.replace(/\/+$/u, '');
  const cut = plain.lastIndexOf('/');
  const name = plain.slice(cut + 1);
  if (name === '..' || name === '.' || name === '') return await really(path);
  const folder = await really(plain.slice(0, cut) || '/');
  return folder === undefined ? undefined : `${folder === '/' ? '' : folder}/${name}`;
}

/** Where a new link would stand: in the folder of that name when there is one, else at the name itself. */
export async function linkedAt(path: string): Promise<string | undefined> {
  const real = await really(path);
  const folder = real === undefined ? undefined : await stat(real).catch(() => undefined);
  return folder?.isDirectory() === true ? real : await reallyNamed(path);
}
