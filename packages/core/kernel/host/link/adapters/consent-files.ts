/**
 * The disk side of a linked machine's consent: `allow.json` read only when nobody else could have written it and written
 * `0600` through a temporary name, real paths as this machine resolves them, and whether each harness's sign-in file exists.
 */
import { lstat, open, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LinkHostLogin } from '../../../contract/host-link.ts';
import type { TailImplementation } from '../../../contract/kernel.ts';
import { harnessTranscriptRoots, makePrivateFolder } from '../../hosted/adapters/real.ts';
import type { ConsentPlaces, ConsentStore } from '../lib/consent.ts';

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';

/** Far above 64 folders with the longest paths: a file past it is not one this command wrote. */
const MAX_BYTES = 512 * 1024;

async function readSmall(path: string): Promise<string> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_BYTES)
      throw new Error(`${path} is larger than anything this command writes, so nothing is allowed; delete it.`);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}

/** `allow.json` in `folder` (the host key's own). */
export function consentStore(folder: string): ConsentStore {
  const path = join(folder, 'allow.json');
  return {
    read: async () => {
      const found = await lstat(path).catch((error: unknown) => (missing(error) ? undefined : Promise.reject(error)));
      if (found === undefined) return undefined;
      if (!found.isFile() || found.uid !== process.getuid?.() || (found.mode & 0o077) !== 0)
        throw new Error(
          `${path} is not this user's own private file, so nothing is allowed; fix it with chmod 600 or delete it.`,
        );
      return await readSmall(path);
    },
    write: async text => {
      await makePrivateFolder(folder);
      const temporary = `${path}.${String(process.pid)}.tmp`;
      await writeFile(temporary, text, { mode: 0o600, flag: 'wx' });
      await rename(temporary, path);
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
    forbidden: [stateHome, ...harnessTranscriptRoots(userHome, stateHome), ...moved],
  };
}

/** The logins this machine has, by name only: one per harness, the user's own `host` sign-in. */
export function hostLogins(
  halves: readonly TailImplementation[],
  userHome: string,
): () => Promise<readonly LinkHostLogin[]> {
  return async () => {
    const logins: LinkHostLogin[] = [];
    for (const half of halves) {
      if (half.hostSignInFile === undefined) continue;
      const signedIn = await stat(join(userHome, half.hostSignInFile)).then(
        found => found.isFile(),
        () => false,
      );
      logins.push({ harness: half.plugin, name: 'host', signedIn });
    }
    return logins;
  };
}
