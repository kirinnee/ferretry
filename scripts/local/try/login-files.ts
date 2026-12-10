/**
 * Touching the try-login files on the host. A try container mounts `~/.fy-try/logins/…` read-write, so every name in there is
 * attacker-shaped: a link to `~/.claude.json`, a FIFO, a hard link. The host therefore (1) never READS one without
 * `O_NOFOLLOW` and a look at what the open descriptor is, and (2) never WRITES one in place: a credential is put there by
 * writing a fresh temp file (`O_EXCL`, `O_NOFOLLOW`, 0600) in the same folder and `rename`-ing it over the name. `rename`
 * replaces a link itself and never follows it. The host harness never runs against these folders at all (see `fy-try login`).
 */
import {
  chmodSync,
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

/** What a try-login file is, judged without following a link. */
export type SafeRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'tampered' }
  | { readonly kind: 'ok'; readonly text: string };

const isPlain = (stat: { isFile(): boolean; isSymbolicLink(): boolean; nlink: number }): boolean =>
  stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1;

/** Read a file the container may have written. A link, FIFO, device, directory or hard-linked file is `tampered`, never read. */
export function safeReadFile(path: string): SafeRead {
  let before;
  try {
    before = lstatSync(path);
  } catch (error) {
    return (error as { code?: string }).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'tampered' };
  }
  if (!isPlain(before)) return { kind: 'tampered' };
  let fd: number;
  try {
    // O_NOFOLLOW: a link swapped in after the lstat fails here; O_NONBLOCK: a FIFO swapped in does not hang the open.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return { kind: 'tampered' };
  }
  try {
    if (!isPlain(fstatSync(fd))) return { kind: 'tampered' };
    return { kind: 'ok', text: readFileSync(fd, 'utf8') };
  } finally {
    closeSync(fd);
  }
}

/** `safeReadFile` as parsed JSON; unreadable JSON reads as `undefined` (not signed in). */
export function safeReadJson(
  path: string,
): { readonly tampered: true } | { readonly tampered: false; readonly value: unknown } {
  const read = safeReadFile(path);
  if (read.kind === 'tampered') return { tampered: true };
  if (read.kind === 'missing') return { tampered: false, value: undefined };
  try {
    return { tampered: false, value: JSON.parse(read.text) };
  } catch {
    return { tampered: false, value: undefined };
  }
}

/**
 * The folder a credential is placed in must be a real folder (not a link) owned by the caller; its mode is set to 0700.
 * Returns a sentence when it refuses, else `undefined`.
 */
export function checkLoginDir(dir: string, uid: number | undefined = process.getuid?.()): string | undefined {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch {
    return `${dir} does not exist`;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory())
    return `${dir} is not a real folder (a link or a file is there); refusing to write into it`;
  if (uid !== undefined && stat.uid !== uid) return `${dir} is not owned by this user; refusing to write into it`;
  if ((stat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return undefined;
}

/** Create `dir` (and parents) as a 0700 folder; `mkdir`'s mode is masked by umask, so it is set again. */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/**
 * Run `use` in a FRESH staging folder (`<stagingRoot>/<prefix>-…`, 0700) that nothing mounts, and delete it afterwards
 * whatever happens, so a sign-in never runs against a folder a container wrote and leaves no credential behind.
 */
export function withStaging<T>(stagingRoot: string, prefix: string, use: (dir: string) => T): T {
  ensureDir(stagingRoot);
  const dir = mkdtempSync(join(stagingRoot, `${prefix}-`));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Put one credential file from the staging home into a try-login folder, never following a link. The staged file is read
 * without following a link; the folder is checked; a temp file is written there (`O_CREAT|O_EXCL|O_NOFOLLOW`, 0600), flushed
 * and renamed over the name. Whatever was at the name (a planted link included) is replaced, and its target is never touched.
 * Returns a sentence when it refuses, else `undefined`.
 */
export function placeCredential(staged: string, toDir: string, name: string): string | undefined {
  const read = safeReadFile(staged);
  if (read.kind === 'missing') return `the sign-in did not write ${staged}`;
  if (read.kind === 'tampered') return `${staged} is not a plain file; refusing to copy it`;
  const problem = checkLoginDir(toDir);
  if (problem !== undefined) return problem;
  const temp = join(toDir, `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, read.text);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temp, join(toDir, name));
    return undefined;
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(temp);
    } catch {
      /* already gone */
    }
    return `could not place ${name} in ${toDir}: ${(error as Error).message}`;
  }
}
