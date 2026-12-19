/**
 * Copying a file the PR's own build wrote. The build container writes that tree, so every name in it is attacker-shaped:
 * a link to `~/.ssh/id_ed25519`, a FIFO that hangs the copy, a hard link to a file of the owner's. `cp` follows a link and
 * would put the target's bytes into the instance, so this never uses it: the file is opened without following a link,
 * judged by what the open descriptor says it is, and only then read.
 */
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { builtFileProblem } from './lib.ts';

const facts = (stat: { isFile(): boolean; isSymbolicLink(): boolean; nlink: number }) => ({
  regular: stat.isFile(),
  symlink: stat.isSymbolicLink(),
  nlink: stat.nlink,
});

/**
 * Copy `built` (a file inside `tree`) to `target` as a mode-755 regular file. Returns a sentence when it refuses, else
 * `undefined`. Refuses: a missing file, a symlink, anything but a regular file, more than one hard link, and a path whose
 * folders lead outside `tree` (a `dist` that is a link).
 */
export function copyBuiltFile(tree: string, built: string, target: string): string | undefined {
  let before;
  try {
    before = lstatSync(built);
  } catch {
    return `the compile did not produce ${built}`;
  }
  const first = builtFileProblem(facts(before), built);
  if (first !== undefined) return first;
  // The folders above the file must be real folders of the tree, not links out of it.
  try {
    if (realpathSync(dirname(built)) !== join(realpathSync(tree), 'dist', 'bin')) {
      return `${built} is not inside the tree's own dist/bin; refusing to copy it`;
    }
  } catch {
    return `${built} could not be resolved`;
  }
  let fd: number;
  try {
    // O_NOFOLLOW: a link swapped in after the lstat fails here; O_NONBLOCK: a FIFO swapped in does not hang the open.
    fd = openSync(built, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return `${built} could not be opened without following a link; refusing to copy it`;
  }
  try {
    const open = builtFileProblem(facts(fstatSync(fd)), built);
    if (open !== undefined) return open;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(fd), { mode: 0o755, flag: 'wx' });
    return undefined;
  } finally {
    closeSync(fd);
  }
}
