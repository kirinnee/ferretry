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
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tooLargeText } from './lib.ts';

/**
 * Exactly `size` bytes (the count `fstat` gave) from the start of an open descriptor, fewer if the file shrank: a container
 * that appends meanwhile cannot make this read more than the size that passed the cap.
 */
export function readFdBytes(fd: number, size: number): Buffer {
  const buffer = Buffer.alloc(size);
  let filled = 0;
  while (filled < buffer.length) {
    const got = readSync(fd, buffer, filled, buffer.length - filled, filled);
    if (got === 0) break;
    filled += got;
  }
  return buffer.subarray(0, filled);
}

/** What a try-login file is, judged without following a link. `tooLarge` is a plain file over the call site's cap. */
export type SafeRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'tampered' }
  | { readonly kind: 'tooLarge' }
  | { readonly kind: 'ok'; readonly text: string };

const isPlain = (stat: { isFile(): boolean; isSymbolicLink(): boolean; nlink: number }): boolean =>
  stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1;

/** The most a file a container wrote is read at unless the call site says otherwise: a login or config file is small. */
export const SAFE_READ_MAX_BYTES = 1 << 20;
/** Claude Code keeps its project history in `.claude.json` and it grows (263 KiB measured on one host), so it gets a larger cap. */
export const CLAUDE_JSON_MAX_BYTES = 16 << 20;
/** `auth.json` and `.credentials.json`. */
export const CREDENTIAL_MAX_BYTES = SAFE_READ_MAX_BYTES;
/** A yaml under the slot home's `config/`. */
export const SLOT_YAML_MAX_BYTES = SAFE_READ_MAX_BYTES;

/** The cap for a try-login file by its name. */
export const readCapFor = (name: string): number =>
  name === '.claude.json' ? CLAUDE_JSON_MAX_BYTES : CREDENTIAL_MAX_BYTES;

/**
 * Read a file the container may have written. A link, FIFO, device, directory or hard-linked file is `tampered`, never
 * read; a plain file over `maxBytes` is `tooLarge`, never read. `opened` (optional) judges the open descriptor's own
 * `fstat`, so a caller can prove the descriptor is the file it meant (a `false` reads as `tampered`).
 */
export function safeReadFile(
  path: string,
  maxBytes: number = SAFE_READ_MAX_BYTES,
  opened?: (stat: { readonly dev: number; readonly ino: number }) => boolean,
): SafeRead {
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
    const open = fstatSync(fd);
    if (!isPlain(open)) return { kind: 'tampered' };
    if (open.size > maxBytes) return { kind: 'tooLarge' };
    if (opened !== undefined && !opened(open)) return { kind: 'tampered' };
    return { kind: 'ok', text: readFdBytes(fd, open.size).toString('utf8') };
  } finally {
    closeSync(fd);
  }
}

/** `safeReadFile` as parsed JSON; unreadable JSON reads as `undefined` (not signed in). */
export function safeReadJson(
  path: string,
  maxBytes: number = SAFE_READ_MAX_BYTES,
):
  | { readonly tampered: true }
  | { readonly tampered: false; readonly tooLarge: true }
  | { readonly tampered: false; readonly tooLarge?: false; readonly value: unknown } {
  const read = safeReadFile(path, maxBytes);
  if (read.kind === 'tampered') return { tampered: true };
  if (read.kind === 'tooLarge') return { tampered: false, tooLarge: true };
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

/** The exit code a shell reports for a process ended by this signal (128 + its number). */
export const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
export type CleanupSignal = keyof typeof SIGNAL_EXIT_CODES;
const CLEANUP_SIGNALS = Object.keys(SIGNAL_EXIT_CODES) as readonly CleanupSignal[];

/** The one child process a sign-in runs: how to pass a signal on, and a promise that is settled once it has exited. */
export interface TrackedChild {
  readonly kill: (signal: CleanupSignal | 'SIGKILL') => void;
  readonly exited: Promise<unknown>;
}

/** The slice of `process` the signal handlers need, so a test can hand in an emitter instead of the real thing. */
export interface SignalHost {
  on(signal: CleanupSignal, listener: () => void): unknown;
  off(signal: CleanupSignal, listener: () => void): unknown;
}

/**
 * While `use` runs, Ctrl-C (SIGINT), SIGTERM and SIGHUP do not kill this process on the spot: the signal is passed on to
 * the tracked child, this waits for the child to exit, deletes the staging folder, and only then exits with the shell's
 * code for that signal (130, 143, 129). Without it a Ctrl-C at the code prompt left `staging/<harness>-…` behind, because
 * a blocked `spawnSync` never reaches its `finally`. A SECOND signal while the child is still alive (it ignores the first)
 * `SIGKILL`s it, so Ctrl-C twice always gets out; the exit code is still the first signal's. The handlers are removed again
 * when `use` ends.
 */
export async function withStagingUntilSignal<T>(
  stagingRoot: string,
  prefix: string,
  use: (dir: string, track: (child: TrackedChild) => void) => Promise<T>,
  signals: SignalHost = process,
  exit: (code: number) => void = code => process.exit(code),
): Promise<T> {
  ensureDir(stagingRoot);
  const dir = mkdtempSync(join(stagingRoot, `${prefix}-`));
  let child: TrackedChild | undefined;
  let leaving = false;
  let killed = false;
  const handlers = CLEANUP_SIGNALS.map(signal => {
    const handler = (): void => {
      if (leaving) {
        // A second signal means the first did not end the child (it ignores it): kill it. The first signal's handler is
        // already waiting on `exited`, so it removes staging and exits with the first signal's code once the kill lands.
        if (!killed) {
          killed = true;
          child?.kill('SIGKILL');
        }
        return;
      }
      leaving = true;
      child?.kill(signal);
      void (child?.exited ?? Promise.resolve()).then(() => {
        rmSync(dir, { recursive: true, force: true });
        exit(SIGNAL_EXIT_CODES[signal]);
      });
    };
    signals.on(signal, handler);
    return [signal, handler] as const;
  });
  try {
    return await use(dir, tracked => {
      child = tracked;
    });
  } finally {
    for (const [signal, handler] of handlers) signals.off(signal, handler);
    // A signal that is being handled owns the folder's removal and the exit; do not race it.
    if (!leaving) rmSync(dir, { recursive: true, force: true });
  }
}

/** A staging folder untouched this long belongs to a login that is gone (a SIGKILL, a power cut, a crash). */
export const STALE_STAGING_MS = 60 * 60 * 1000;

/**
 * Delete the stale folders under `stagingRoot` that an earlier `login` left behind, and return how many. An entry is removed
 * only when it is a real folder (`lstat`: a link is never one) owned by `uid`, directly under `stagingRoot`, not touched for
 * `maxAgeMs`; it is removed with `rm`'s own semantics, so a link inside it is removed itself and never followed. A
 * `stagingRoot` that is itself a link, or not ours, sweeps nothing.
 */
export function sweepStaging(
  stagingRoot: string,
  now: number = Date.now(),
  maxAgeMs: number = STALE_STAGING_MS,
  uid: number | undefined = process.getuid?.(),
): number {
  let swept = 0;
  try {
    const root = lstatSync(stagingRoot);
    if (root.isSymbolicLink() || !root.isDirectory() || (uid !== undefined && root.uid !== uid)) return 0;
    for (const name of readdirSync(stagingRoot)) {
      const path = join(stagingRoot, name);
      try {
        const stat = lstatSync(path);
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
        if (uid !== undefined && stat.uid !== uid) continue;
        if (now - Math.max(stat.mtimeMs, stat.ctimeMs) < maxAgeMs) continue;
        rmSync(path, { recursive: true, force: true });
        swept += 1;
      } catch {
        /* one that cannot be removed is left; the next login tries again */
      }
    }
  } catch {
    /* no staging folder yet, or unreadable: nothing to sweep */
  }
  return swept;
}

/**
 * Put one credential file from the staging home into a try-login folder, never following a link. The staged file is read
 * without following a link; the folder is checked; a temp file is written there (`O_CREAT|O_EXCL|O_NOFOLLOW`, 0600), flushed
 * and renamed over the name. Whatever was at the name (a planted link included) is replaced, and its target is never touched.
 * Returns a sentence when it refuses, else `undefined`.
 */
export function placeCredential(staged: string, toDir: string, name: string): string | undefined {
  const read = safeReadFile(staged, readCapFor(name));
  if (read.kind === 'missing') return `the sign-in did not write ${staged}`;
  if (read.kind === 'tooLarge') return tooLargeText(staged);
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
