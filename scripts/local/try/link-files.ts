/**
 * The connect-link file `fy-try link <pr> --out <file>` writes, and the lock that keeps one minter per instance.
 *
 * THE FILE HOLDS A LIVE CREDENTIAL (a pairing link), so it is made the way a secret is made: a new file, never an existing one
 * (`O_CREAT|O_EXCL`, which also refuses a link planted at the name), never following a link (`O_NOFOLLOW`), mode `0600`, in an
 * existing folder the caller owns that nobody else can write. The folder is opened once (`O_DIRECTORY|O_NOFOLLOW`) and the
 * file is made THROUGH that descriptor (`/proc/self/fd/<n>/<name>`, Linux), so a folder swapped for a link between the check and
 * the write cannot move the file. `--replace` and `--roll` write a temp file the same way and `rename` it over the name: a
 * rename replaces a link itself and never follows it.
 *
 * Nothing in here prints, logs or returns the link; the caller hands it in and it goes to the file and nowhere else.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

/** A name this tool will create or delete: one plain entry, no separator, no control character, not `.` or `..`. */
export function linkNameProblem(name: string): string | undefined {
  if (name === '' || name === '.' || name === '..') return `"${name}" is not a file name`;
  if (name.length > 200 || /[/\\\u0000-\u001f\u007f]/u.test(name))
    return 'the file name has a separator or a control character in it';
  return undefined;
}

/** Folders and paths that carry bytes somewhere other than a new file: the link would go to a terminal, a socket or a pipe. */
const NOT_A_PLACE = /^\/(dev|proc|sys)(\/|$)/u;

/** The sentence when `file` can never be where a link is written, or `undefined`. A relative path is taken from the working folder. */
export function linkPathProblem(file: string, cwd: string = process.cwd()): string | undefined {
  if (file === '' || file.includes('\u0000')) return '--out needs a file name';
  const absolute = isAbsolute(file) ? file : resolve(cwd, file);
  if (NOT_A_PLACE.test(absolute)) {
    return `${absolute} is not a place a link may be written: it would reach a terminal or a pipe, and this tool never prints the link`;
  }
  return linkNameProblem(basename(absolute));
}

const folderOwnedAndPrivate = (
  stat: { isDirectory(): boolean; isSymbolicLink(): boolean; uid: number; mode: number },
  uid: number | undefined,
): boolean =>
  stat.isDirectory() && !stat.isSymbolicLink() && (uid === undefined || stat.uid === uid) && (stat.mode & 0o022) === 0;

/** What a folder must be before a link is put in it: a real folder (not a link), owned by the caller, not writable by anyone else. */
export function linkFolderProblem(dir: string, uid: number | undefined = process.getuid?.()): string | undefined {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch {
    return `${dir} does not exist; make it first (a link is only written into an existing folder)`;
  }
  if (stat.isSymbolicLink()) return `${dir} is a link, not a folder; refusing to write a link there`;
  if (!stat.isDirectory()) return `${dir} is not a folder`;
  if (uid !== undefined && stat.uid !== uid) return `${dir} is not owned by you; refusing to write a link there`;
  if ((stat.mode & 0o022) !== 0)
    return `${dir} can be written by other users; refusing to write a link there (chmod go-w it)`;
  return undefined;
}

/** Runs `use` with the open descriptor of `dir`, after proving the descriptor is the folder that was checked. */
function inFolder<T>(dir: string, uid: number | undefined, use: (through: (name: string) => string) => T): T | string {
  const problem = linkFolderProblem(dir, uid);
  if (problem !== undefined) return problem;
  let fd: number;
  try {
    fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    return `${dir} could not be opened as a folder without following a link`;
  }
  try {
    const stat = fstatSync(fd);
    const before = lstatSync(dir);
    if (stat.ino !== before.ino || stat.dev !== before.dev || !folderOwnedAndPrivate(stat, uid)) {
      return `${dir} changed while it was being checked; refusing to write a link there`;
    }
    return use(name => `/proc/self/fd/${fd}/${name}`);
  } finally {
    closeSync(fd);
  }
}

/** Writes `text` into a NEW file at `path` (exclusive, no link followed, 0600). Returns a sentence when it cannot. */
function writeNew(path: string, text: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EEXIST'
      ? 'that file already exists; use a new name, or --replace to put a fresh link over it'
      : `the file could not be created (${(error as NodeJS.ErrnoException).code ?? 'error'})`;
  }
  try {
    fchmodSync(fd, 0o600);
    const bytes = Buffer.from(text);
    let written = 0;
    while (written < bytes.length) written += writeSync(fd, bytes, written);
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Puts `line` and a newline into `file`: a new file, or with `replace` a fresh temp file renamed over the old name. Returns a
 * sentence when it refuses, else `undefined`. Nothing is left behind on a refusal.
 */
export function writeLinkFile(
  file: string,
  line: string,
  options: { readonly replace: boolean; readonly uid?: number | undefined; readonly cwd?: string },
): string | undefined {
  const absolute = isAbsolute(file) ? file : resolve(options.cwd ?? process.cwd(), file);
  const refused = linkPathProblem(absolute);
  if (refused !== undefined) return refused;
  const name = basename(absolute);
  const outcome = inFolder(dirname(absolute), options.uid ?? process.getuid?.(), through => {
    if (!options.replace) return writeNew(through(name), `${line}\n`);
    const temp = `.${name}.${randomBytes(6).toString('hex')}.tmp`;
    const wrote = writeNew(through(temp), `${line}\n`);
    if (wrote !== undefined) return wrote;
    try {
      renameSync(through(temp), through(name));
      return undefined;
    } catch (error) {
      try {
        unlinkSync(through(temp));
      } catch {
        // nothing to tidy
      }
      return `the file could not be replaced (${(error as NodeJS.ErrnoException).code ?? 'error'})`;
    }
  });
  return outcome;
}

/** Deletes a link file this tool made: only a plain single-name file the caller owns, never a link or anything else. */
export function forgetLinkFile(
  file: string,
  options: { readonly uid?: number | undefined; readonly cwd?: string } = {},
): string | undefined {
  const absolute = isAbsolute(file) ? file : resolve(options.cwd ?? process.cwd(), file);
  const refused = linkPathProblem(absolute);
  if (refused !== undefined) return refused;
  const uid = options.uid ?? process.getuid?.();
  const outcome = inFolder(dirname(absolute), uid, through => {
    const path = through(basename(absolute));
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      return `${absolute} does not exist`;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1)
      return `${absolute} is not a plain file; not deleting it`;
    if (uid !== undefined && stat.uid !== uid) return `${absolute} is not owned by you; not deleting it`;
    try {
      unlinkSync(path);
      return undefined;
    } catch (error) {
      return `${absolute} could not be deleted (${(error as NodeJS.ErrnoException).code ?? 'error'})`;
    }
  });
  return outcome;
}

// ─── one minter per instance ─────────────────────────────────────────────────────────────────────────────────────

/** Whether a process exists (signal 0 asks and sends nothing). EPERM still means it exists. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export type LinkLock = { readonly held: true; release(): void } | { readonly held: false; readonly holder: number };

/**
 * One minter per instance: a file made with `O_EXCL` that holds the owner's pid. A holder whose pid is gone is stale and is taken
 * over (once); a live one is refused. `fy-try link` and `fy-try pair` both take it, because a second minter would replace the code
 * the first one is showing. The file lives in the slot folder, which no container can reach (only `bin/` and `home/` are mounted).
 */
export function acquireLinkLock(
  path: string,
  pid: number = process.pid,
  alive: (pid: number) => boolean = pidAlive,
): LinkLock {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        writeSync(fd, `${pid}\n`);
      } finally {
        closeSync(fd);
      }
      return {
        held: true,
        release: () => {
          if (heldBy(path) === pid) unlinkQuietly(path);
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const holder = heldBy(path);
    if (holder !== undefined && alive(holder)) return { held: false, holder };
    unlinkQuietly(path);
  }
  return { held: false, holder: heldBy(path) ?? 0 };
}

function heldBy(path: string): number | undefined {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const pid = Number(readFileSync(fd, 'utf8').trim());
      return Number.isInteger(pid) && pid > 0 ? pid : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // already gone
  }
}

/** The lock file of one instance, in its slot folder. */
export const linkLockPath = (slotFolder: string): string => join(slotFolder, 'link.lock');
