import { readlink } from 'node:fs/promises';
import path from 'node:path';
import { isPositiveInteger } from '../index.ts';

/** The name Chrome gives the link that says which browser holds a profile. */
export const SINGLETON_LOCK = 'SingletonLock';

/**
 * What the profile's lock link says, read and never followed.
 *
 * On Linux and macOS Chrome makes `SingletonLock` a symbolic link whose text is `<computer>-<pid>` and which
 * leads to no file, so anything that FOLLOWS it (`existsSync`, `stat`) answers "no" for as long as Chrome runs.
 * This is the one reader of that text: it only reads, and never removes anything.
 */
export type SingletonLockRead =
  | { readonly kind: 'missing' }
  /** Not a link, not readable, another computer's name, or no pid in it: nothing to rely on. */
  | { readonly kind: 'unknown'; readonly detail: string }
  /** This computer's Chrome, `pid`, with the link's `text` so one link can be told from another. */
  | { readonly kind: 'held'; readonly pid: number; readonly text: string };

export async function readSingletonLock(profile: string, hostname: string): Promise<SingletonLockRead> {
  let target: string;
  try {
    target = await readlink(path.join(profile, SINGLETON_LOCK));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'unknown', detail: 'not a readable symlink' };
  }
  const match = path.basename(target).match(/^(.+)-(\d+)$/);
  if (!match || match[1] !== hostname || !isPositiveInteger(Number(match[2]))) {
    return { kind: 'unknown', detail: 'owner hostname or pid is not local and parseable' };
  }
  return { kind: 'held', pid: Number(match[2]), text: target };
}

/** Whether a process of this computer exists; a process that is not ours (`EPERM`) still exists. */
export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
