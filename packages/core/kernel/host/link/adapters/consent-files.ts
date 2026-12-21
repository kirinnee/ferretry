/**
 * The disk side of a linked machine's consent: `allow.json` read only when nobody else could have written it and written
 * `0600` through a temporary name, real paths as this machine resolves them, and whether each harness's sign-in file exists.
 */
import { constants } from 'node:fs';
import { type FileHandle, open, realpath, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { milliseconds } from '@ferretry/std';
import type { LinkHostLogin } from '../../../contract/host-link.ts';
import type { TailImplementation } from '../../../contract/kernel.ts';
import { systemClock } from '../../adapters/clock.ts';
import { lockPrivateFile } from '../../adapters/private-file-lock.ts';
import { harnessTranscriptRoots, makePrivateFolder } from '../../hosted/adapters/real.ts';
import type { ConsentPlaces, ConsentStore } from '../lib/consent.ts';

const nothing = (): undefined => undefined;
const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;

/** Far above 64 folders with the longest paths: a file past it is not one this command wrote. */
const MAX_BYTES = 512 * 1024;
/** How long a command waits for another's turn. A command that died holds nothing: the kernel lets go of its lock. */
const LOCK_WAIT_MS = 2_000;
const LOCK_POLL_MS = 50;
const LOCK_NAME = 'allow.json.lock';

const untrusted = (path: string): Error =>
  new Error(`${path} is not this user's own private file, so nothing is allowed; fix it with chmod 600 or delete it.`);

/**
 * The list, opened ONCE and never through a link, then judged and read on that one open file: what was checked is what is
 * read. Non-blocking, so a pipe put at the name cannot hold the command.
 */
async function readTrusted(path: string): Promise<string | undefined> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined;
    if (codeOf(error) === 'ELOOP') throw untrusted(path);
    throw error;
  }
  try {
    const found = await file.stat();
    if (!found.isFile() || found.uid !== process.getuid?.() || (found.mode & 0o077) !== 0) throw untrusted(path);
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_BYTES)
      throw new Error(`${path} is larger than anything this command writes, so nothing is allowed; delete it.`);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}

/** The turn at the list: the shared OS lock on its own private file, polled for until `LOCK_WAIT_MS` is spent. */
async function takeTurn(folder: string): Promise<() => void> {
  const clock = systemClock();
  const giveUp = clock.nowMs() + LOCK_WAIT_MS;
  for (;;) {
    const release = lockPrivateFile(folder, LOCK_NAME, 'consent list');
    if (release !== undefined) return release;
    if (clock.nowMs() >= giveUp)
      throw new Error('Another `fyd tails allow` or `deny` is running on this machine: try again.');
    await clock.sleep(milliseconds(LOCK_POLL_MS));
  }
}

/** `allow.json` in `folder` (the host key's own). */
export function consentStore(folder: string): ConsentStore {
  const path = join(folder, 'allow.json');
  const tempPath = `${path}.tmp`;
  return {
    read: async () => await readTrusted(path),
    lock: async () => {
      await makePrivateFolder(folder);
      let unlock: (() => void) | undefined = await takeTurn(folder);
      const end = (): void => {
        const held = unlock;
        unlock = undefined;
        held?.();
      };
      // One commit per turn. It is claimed before anything is touched, so a turn that was let go of (its lock may now be
      // another command's) or already committed can never reach the shared temporary name.
      let committing: Promise<void> | undefined;
      let finished = false;
      const write = async (text: string): Promise<void> => {
        try {
          // Only the holder of the turn writes this name, so a left-over one is no one's: replace it, never trust it.
          await rm(tempPath, { force: true });
          const next = await open(tempPath, 'wx', 0o600);
          try {
            await next.writeFile(text);
          } finally {
            await next.close();
          }
          await rename(tempPath, path);
        } catch (error) {
          await rm(tempPath, { force: true }).catch(nothing);
          throw error;
        }
      };
      return {
        commit: async text => {
          if (finished || committing !== undefined)
            throw new Error('This turn at allow.json is over, so nothing is written; take a new turn.');
          committing = write(text);
          try {
            await committing;
          } finally {
            finished = true;
            end();
          }
        },
        release: async () => {
          finished = true;
          // The lock stays held until a commit already writing is done, so nobody else's turn overlaps its write.
          await committing?.catch(nothing);
          end();
        },
      };
    },
  };
}

/**
 * Where no folder may be allowed: the Ferretry home of this machine, and each harness's own home, wherever its environment
 * variable puts it.
 */
export function consentPlaces(
  userHome: string,
  stateHome: string,
  env: Readonly<Record<string, string | undefined>>,
): ConsentPlaces {
  const moved = [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME].filter(
    (value): value is string => value?.startsWith('/') === true,
  );
  return {
    realFolder: async path => {
      try {
        const real = await realpath(path);
        return (await stat(real)).isDirectory() ? real : undefined;
      } catch {
        return undefined;
      }
    },
    identity: async path => {
      try {
        const found = await stat(path, { bigint: true });
        return found.isDirectory() ? `${found.dev}:${found.ino}:${found.birthtimeNs}` : undefined;
      } catch {
        return undefined;
      }
    },
    forbidden: [stateHome, ...harnessTranscriptRoots(userHome, stateHome), ...moved],
  };
}

/** The logins this machine has, by name only: one per harness, the user's own `host` sign-in, wherever it is kept. */
export function hostLogins(
  halves: readonly TailImplementation[],
  userHome: string,
  env: Readonly<Record<string, string | undefined>>,
): () => Promise<readonly LinkHostLogin[]> {
  return async () => {
    const logins: LinkHostLogin[] = [];
    for (const half of halves) {
      const kept = half.hostSignIn;
      if (kept === undefined) continue;
      const moved = kept.directoryVariable === undefined ? undefined : env[kept.directoryVariable];
      const directory = moved?.startsWith('/') === true ? moved : join(userHome, kept.directory);
      const signedIn = (await stat(join(directory, kept.file)).catch(nothing))?.isFile() === true;
      logins.push({ harness: half.plugin, name: 'host', signedIn });
    }
    return logins;
  };
}
