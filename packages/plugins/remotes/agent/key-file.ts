import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { DaemonIdSchema, PairedDeviceIdSchema } from '@ferretry/plugin-access/contract';
import pkg from '../package.json' with { type: 'json' };

/**
 * THE WORKER'S KEY FILE: the one place the worker's private key lives.
 *
 * The file is `0600` inside a `0700` directory the current user owns. Reading it REFUSES, with a sentence, a file or directory
 * that another user could read, that is not a plain file or directory (a symlink is refused: it could point anywhere), or
 * that belongs to someone else. Refusing rather than repairing is deliberate: a key another user may already have read
 * is not made safe by tightening the mode afterwards, and the person should know it happened. The key is never logged,
 * printed or put in an error: every sentence here names a path and a mode, never a value.
 */

/** The binary's own name, read from this package's `bin` key so nothing hand-writes it (two-name model). */
export const WORKER_BIN: string = Object.keys(pkg.bin)[0] ?? 'worker';

const FILE_NAME = 'identity.json';
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** What a registered worker keeps: who it is on one daemon, and the key that proves it. */
const WorkerIdentitySchema = z.strictObject({
  version: z.literal(1),
  daemonId: DaemonIdSchema,
  deviceId: PairedDeviceIdSchema,
  daemonName: z.string().min(1).max(200),
  /** The Ed25519 SubjectPublicKeyInfo, base64url. */
  publicKey: z.string().min(1),
  /** The Ed25519 PKCS#8 private key, base64url. THE secret: it never leaves this file. */
  privateKey: z.string().min(1),
  /** The 22-character id of this install's sessions (the daemon reads exactly this length). */
  appSession: z.string().regex(/^[A-Za-z0-9_-]{22}$/u),
  registeredAt: z.iso.datetime(),
});
export type WorkerIdentity = z.infer<typeof WorkerIdentitySchema>;

/** A sentence for a person: the key file cannot be used, and what to do about it. */
export class KeyFileError extends Error {
  override readonly name = 'KeyFileError';
}

/** Where the key lives: `$FYW_HOME`, else `$XDG_CONFIG_HOME/<bin>`, else `~/.config/<bin>`. */
export function keyDirectory(env: Readonly<Record<string, string | undefined>>): string {
  const explicit = env.FYW_HOME;
  if (explicit !== undefined && explicit !== '') return explicit;
  const config = env.XDG_CONFIG_HOME;
  if (config !== undefined && config !== '') return join(config, WORKER_BIN);
  const home = env.HOME;
  if (home === undefined || home === '')
    throw new KeyFileError('Cannot tell where to keep the key: set HOME or FYW_HOME.');
  return join(home, '.config', WORKER_BIN);
}

export const identityPath = (directory: string): string => join(directory, FILE_NAME);

const owner = (): number | undefined => process.getuid?.();

function modeText(mode: number): string {
  return (mode & 0o777).toString(8).padStart(4, '0');
}

/** Refuses a directory or file another user could reach. `undefined` means it does not exist. */
function inspect(path: string, kind: 'directory' | 'file'): { readonly mode: number } | undefined {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new KeyFileError(`Cannot read ${path}: ${(reason as Error).message}`);
  }
  if (kind === 'directory' ? !stat.isDirectory() : !stat.isFile()) {
    throw new KeyFileError(`${path} is not a plain ${kind} (a link or something else), so it is not used.`);
  }
  const uid = owner();
  if (uid !== undefined && stat.uid !== uid) {
    throw new KeyFileError(`${path} belongs to another user, so it is not used.`);
  }
  if ((stat.mode & 0o077) !== 0) {
    const fix = kind === 'file' ? 'chmod 600' : 'chmod 700';
    throw new KeyFileError(
      `${path} can be read by other users (mode ${modeText(stat.mode)}), so the worker will not start. ` +
        `Anyone who read the key could act as this machine: remove this machine in the app, delete ${path}, and register again; ` +
        `or, only if you are sure nobody could have read it, run ${fix} on it.`,
    );
  }
  return { mode: stat.mode };
}

/** The identity on disk, `undefined` when this machine has not registered; a sentence-bearing {@link KeyFileError} when it cannot be used. */
export function loadIdentity(directory: string): WorkerIdentity | undefined {
  if (inspect(directory, 'directory') === undefined) return undefined;
  const path = identityPath(directory);
  if (inspect(path, 'file') === undefined) return undefined;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (reason) {
    throw new KeyFileError(`Cannot read ${path}: ${(reason as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const parsed = WorkerIdentitySchema.safeParse(json);
  // Never echo the parse issues: they can quote a value from a file that holds a key.
  if (!parsed.success)
    throw new KeyFileError(`${path} is damaged. Delete it, remove this machine in the app and register again.`);
  return parsed.data;
}

/**
 * Writes the identity ONCE. The directory is created `0700` and the file `0600` from its first byte (no moment where it is wider);
 * an existing identity is never replaced, because replacing it would orphan the daemon's record of this machine.
 */
export function saveIdentity(directory: string, identity: WorkerIdentity): void {
  mkdirSync(directory, { recursive: true, mode: DIR_MODE });
  inspect(directory, 'directory');
  const path = identityPath(directory);
  const temporary = join(directory, `${FILE_NAME}.${process.pid}.tmp`);
  const handle = openSync(temporary, 'wx', FILE_MODE);
  try {
    writeSync(handle, `${JSON.stringify(identity, null, 2)}\n`);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  try {
    // A hard link fails when the name exists, so a second register can never overwrite the first.
    linkSync(temporary, path);
  } catch (reason) {
    if ((reason as NodeJS.ErrnoException).code === 'EEXIST') throw new KeyFileError(alreadyRegistered(path));
    throw new KeyFileError(`Cannot save the key to ${path}: ${(reason as Error).message}`);
  } finally {
    unlinkSync(temporary);
  }
}

export const alreadyRegistered = (path: string): string =>
  `This machine already has a key at ${path}. Remove it in the app (Settings › Machines), delete that file, then register again.`;
