/**
 * THE FERRET'S OWN FOLDER for things thrown away: `<agent home>/tmp`, told to its commands as `TMPDIR`, so what it leaves lies there and not in the
 * `/tmp` that everybody shares. The daemon empties it a while after the ferret ended.
 *
 * It is told by a SHORT name, a link in `/tmp`: a program that opens a socket there (a browser, an ssh agent) may use 103 letters for the whole
 * path, and the way to a ferret's home alone can take more than ninety. The name is the same at every start, for a ferret remembers it. A link
 * that is not ours, or cannot be made, is not used: the long name is right, only long.
 *
 * Both are looked at before EVERY command, for a ferret may tidy either away and the computer tidies `/tmp`: what is gone is made again, and what
 * is another thing by now is not the ferret's own any more.
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readlink, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { OWN_SCRATCH } from '../../contract/index.ts';

/** Up to here a path leaves a program room for its own names. */
const SHORT = 60;

export interface ScratchNow {
  /** The folder by its real path, while it is the plain folder it was at the start. */
  readonly mine?: string;
  /** What the next command is told. */
  readonly told: string;
}

export interface OwnScratch extends ScratchNow {
  /** The folder itself. */
  readonly folder: string;
  /** Looks again, and makes again what is gone. */
  readonly now: () => Promise<ScratchNow>;
}

/** Where its file tools may write: the folder by its real path, and nowhere when another thing stands there. */
export const writableIn = ({ mine }: ScratchNow): readonly string[] => (mine === undefined ? [] : [mine]);

const isMine = (there: { readonly uid: number }): boolean => there.uid === process.getuid?.();

/** Whether the link stands there and leads to the folder; it is made when there is nothing. */
async function linked(name: string, folder: string): Promise<boolean> {
  try {
    await symlink(folder, name);
    return true;
  } catch {
    const there = await lstat(name).catch(() => undefined);
    if (there?.isSymbolicLink() !== true || !isMine(there)) return false;
    return (await readlink(name).catch(() => undefined)) === folder;
  }
}

export async function ownScratch(home: string, links = '/tmp'): Promise<OwnScratch> {
  const folder = join(home, OWN_SCRATCH);
  // Where it lies is asked once: whatever stands by its name later and lies elsewhere is not it.
  const real = join(await realpath(home).catch(() => home), OWN_SCRATCH);
  // The link stays when the agent ends: the next one of this ferret may already be there. It is a name, and what it leads to is emptied.
  const name = join(links, `fy-${createHash('sha256').update(folder).digest('hex').slice(0, 12)}`);
  const now = async (): Promise<ScratchNow> => {
    await mkdir(folder, { recursive: true, mode: 0o700 }).catch(() => undefined);
    const there = await lstat(folder).catch(() => undefined);
    const isPlain = there?.isDirectory() === true && isMine(there);
    if (!isPlain || (await realpath(folder).catch(() => undefined)) !== real) return { told: folder };
    return { mine: real, told: real.length <= SHORT || !(await linked(name, real)) ? real : name };
  };
  return { folder, ...(await now()), now };
}
