/**
 * THE FERRET'S OWN FOLDER for things thrown away: `<agent home>/tmp`, told to its commands as `TMPDIR`, so what it leaves lies there and not in the
 * `/tmp` that everybody shares. The daemon empties it a while after the ferret ended.
 *
 * It is told by a SHORT name, a link in `/tmp`: a program that opens a socket there (a browser, an ssh agent) may use 103 letters for the whole
 * path, and the way to a ferret's home alone can take more than ninety. The name is the same at every start, for a ferret remembers it. A link
 * that is not ours, or cannot be made, is not used: the long name is right, only long.
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readlink, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { OWN_SCRATCH } from '../../contract/index.ts';

/** Up to here a path leaves a program room for its own names. */
const SHORT = 60;
/** A computer that tidies `/tmp` may take the link from under a ferret that runs for weeks. */
const LOOK_AGAIN_MS = 60 * 60_000;

export interface OwnScratch {
  /** The folder itself. */
  readonly folder: string;
  /** What its commands are told. */
  readonly told: string;
}

/** Whether the link stands there and leads to the folder; it is made when there is nothing. */
async function linked(name: string, folder: string): Promise<boolean> {
  try {
    await symlink(folder, name);
    return true;
  } catch {
    const there = await lstat(name).catch(() => undefined);
    if (there?.isSymbolicLink() !== true || there.uid !== process.getuid?.()) return false;
    return (await readlink(name).catch(() => undefined)) === folder;
  }
}

export async function ownScratch(home: string, links = '/tmp'): Promise<OwnScratch> {
  const folder = join(home, OWN_SCRATCH);
  await mkdir(folder, { recursive: true, mode: 0o700 }).catch(() => undefined);
  const name = join(links, `fy-${createHash('sha256').update(folder).digest('hex').slice(0, 12)}`);
  if (folder.length <= SHORT || !(await linked(name, folder))) return { folder, told: folder };
  setInterval(() => void linked(name, folder), LOOK_AGAIN_MS).unref();
  // The link stays when the agent ends: the next one of this ferret may already be there. It is a name, and what it leads to is emptied.
  return { folder, told: name };
}
