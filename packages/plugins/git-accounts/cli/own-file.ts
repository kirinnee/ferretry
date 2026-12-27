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
  readonly home: string;
  /** `TMPDIR`, when it is set. */
  readonly temp: string | undefined;
}

/** A folder's path with no `..` and no slash at its end. */
const plain = (folder: string): string => join(folder, '.').replace(/(.)\/$/u, '$1');
const holds = (folder: string, path: string): boolean => `${path}/`.startsWith(folder === '/' ? '/' : `${folder}/`);

/** Whether `folder` is the home folder or holds it, by its name or on the disk: such a one holds keys, so it is neither a checkout (someone's dotfiles) nor a temp folder. */
const holdsHome = async (folder: string, ports: OwnFilePorts): Promise<boolean> =>
  holds(folder, plain(ports.home)) || (await ports.liesIn(ports.home, folder));

/** The checkout `cwd` is in: the nearest folder with a `.git`. */
async function checkoutOf(cwd: string, ports: OwnFilePorts): Promise<string | undefined> {
  let folder = plain(cwd);
  for (let up = 0; up < MAX_CLIMB; up += 1) {
    if (await ports.exists(join(folder, '.git'))) return folder;
    folder = dirname(folder);
  }
  return undefined;
}

const linkBelow = async (root: string, file: string, ports: OwnFilePorts): Promise<boolean> => {
  for (let part = file; part !== root; part = dirname(part)) if (await ports.isLink(part)) return true;
  return false;
};

/**
 * The file to read for `path`, when it is a regular file in the checkout `cwd` is in or in a temp folder, with no link on the way below
 * that folder: a link can lead anywhere, so none is followed. A guard against a slip (`--body-file ~/.ssh/id_ed25519`), not a wall: the
 * ferret can read what it can read.
 */
export async function ownFile(path: string, cwd: string, ports: OwnFilePorts): Promise<string | undefined> {
  const file = normalize(path);
  const temps = ports.temp === undefined ? TEMP_FOLDERS : [plain(ports.temp), ...TEMP_FOLDERS];
  for (const root of [await checkoutOf(cwd, ports), ...temps]) {
    if (root === undefined || file === root || !holds(root, file) || (await holdsHome(root, ports))) continue;
    return (await ports.isRegularFile(file)) && !(await linkBelow(root, file, ports)) ? file : undefined;
  }
  return undefined;
}
