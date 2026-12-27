import { realpath, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { isRegularFile } from './regular-file.ts';

/** How far above the folder its checkout is looked for. */
const UP = 8;

/** The checkout `cwd` is in: the nearest folder with a `.git`. A home folder that is one (someone's dotfiles) holds keys, so it is none. */
async function checkoutOf(cwd: string, home: string): Promise<string | undefined> {
  let folder = cwd;
  for (let up = 0; up < UP; up += 1) {
    if (await stat(join(folder, '.git')).catch(() => undefined)) return folder === home ? undefined : folder;
    folder = dirname(folder);
  }
  return undefined;
}

/**
 * Whether `path` is a regular file that REALLY lies (links followed) in the checkout `cwd` is in, or in the computer's temp folder, where
 * agents write their drafts. A guard against a slip (`--body-file ~/.ssh/id_ed25519`), not a wall: the ferret can read what it can read.
 */
export async function isOwnFile(path: string, cwd: string, home = homedir()): Promise<boolean> {
  if (!(await isRegularFile(path))) return false;
  const real = await realpath(path);
  for (const folder of [await checkoutOf(cwd, home), tmpdir()])
    if (folder !== undefined && real.startsWith(`${await realpath(folder).catch(() => folder)}${sep}`)) return true;
  return false;
}
