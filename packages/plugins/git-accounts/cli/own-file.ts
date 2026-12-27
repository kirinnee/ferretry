import { dirname, join, normalize } from 'node:path';

/** How many folders above the one a ferret stands in its checkout is looked for: a source tree is easily ten deep. */
export const MAX_CLIMB = 40;
/** Where agents write their drafts beside `TMPDIR` (on a Mac `/tmp` is a link to the second). */
const TEMP_FOLDERS = ['/tmp', '/private/tmp'] as const;

export interface OwnFilePorts {
  readonly exists: (path: string) => Promise<boolean>;
  readonly isRegularFile: (path: string) => Promise<boolean>;
  readonly isLink: (path: string) => Promise<boolean>;
  /** Whether a folder is the other or lies in it on the disk, whatever names the two go by. */
  readonly liesIn: (path: string, folder: string) => Promise<boolean>;
  /** The home folder; not known, no checkout counts. */
  readonly home: string | undefined;
  /** `TMPDIR`, when it is set. */
  readonly temp: string | undefined;
}

/** A folder's path with no `..` and no slash at its end. */
const plain = (folder: string): string => join(folder, '.').replace(/(.)\/$/u, '$1');
const holds = (folder: string, path: string): boolean => `${path}/`.startsWith(folder === '/' ? '/' : `${folder}/`);

/** The checkout `cwd` is in: the nearest folder with a `.git`. One that is the home folder (someone's dotfiles) or holds it holds keys, so it is none. */
async function checkoutOf(cwd: string, ports: OwnFilePorts): Promise<string | undefined> {
  let folder = plain(cwd);
  for (let up = 0; up < MAX_CLIMB; up += 1) {
    if (await ports.exists(join(folder, '.git')))
      return ports.home === undefined || holds(folder, plain(ports.home)) || (await ports.liesIn(ports.home, folder))
        ? undefined
        : folder;
    folder = dirname(folder);
  }
  return undefined;
}

/**
 * The file to read for `path`, when it is a regular file in the checkout `cwd` is in or in a temp folder, with no link on the way below
 * that folder: a link can lead anywhere, so none is followed. A guard against a slip (`--body-file ~/.ssh/id_ed25519`), not a wall: the
 * ferret can read what it can read.
 */
export async function ownFile(path: string, cwd: string, ports: OwnFilePorts): Promise<string | undefined> {
  const file = normalize(path);
  const temps = ports.temp === undefined ? TEMP_FOLDERS : [plain(ports.temp), ...TEMP_FOLDERS];
  const root = [await checkoutOf(cwd, ports), ...temps].find(
    folder => folder !== undefined && folder !== '/' && file !== folder && holds(folder, file),
  );
  if (root === undefined || !(await ports.isRegularFile(file))) return undefined;
  for (let part = file; part !== root; part = dirname(part)) if (await ports.isLink(part)) return undefined;
  return file;
}
