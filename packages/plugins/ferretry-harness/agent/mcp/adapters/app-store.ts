import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

/** Where an app came from: the server that served it and the tool whose result named it. */
interface AppOrigin {
  readonly server: string;
  readonly tool: string;
  readonly resourceUri: string;
}

/** The content-addressed app files of one agent home. The HTML is never anywhere else. */
export interface AppStore {
  /** Stores `html` under its own SHA-256 and returns that hash. Idempotent. */
  put(html: Uint8Array): Promise<{ readonly sha256: string; readonly bytes: number }>;
  /** True when `<sha256>.html` exists (and so was emitted by this agent home). */
  has(sha256: string): Promise<boolean>;
  /** Every server recorded as having served this app. Empty when unknown or the record is unreadable (fail closed). */
  origins(sha256: string): Promise<readonly AppOrigin[]>;
  addOrigin(sha256: string, origin: AppOrigin): Promise<void>;
}

const MAX_ORIGINS = 64;
const HASH = /^[0-9a-f]{64}$/u;
const originsFile = z.strictObject({
  origins: z.array(z.strictObject({ server: z.string(), tool: z.string(), resourceUri: z.string() })).max(MAX_ORIGINS),
});

/** Write-then-rename into `<dir>`: a reader sees the whole file or none, and the file is private to its owner (0600). */
async function writePrivate(directory: string, name: string, bytes: Uint8Array): Promise<void> {
  const temporary = join(directory, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (failure) {
    await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw failure;
  }
  await handle.close();
  try {
    await rename(temporary, join(directory, name));
  } catch (failure) {
    await unlink(temporary).catch(() => undefined);
    throw failure;
  }
}

export function fsAppStore(home: string): AppStore {
  const directory = join(home, 'apps');
  let queue: Promise<unknown> = Promise.resolve();
  /** Origin records are read-modify-write; one at a time keeps two simultaneous captures from losing each other's server. */
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  };
  const ensure = () => mkdir(directory, { recursive: true, mode: 0o700 });

  const readOrigins = async (sha256: string): Promise<readonly AppOrigin[]> => {
    if (!HASH.test(sha256)) return [];
    try {
      const parsed = originsFile.safeParse(JSON.parse(await readFile(join(directory, `${sha256}.json`), 'utf8')));
      return parsed.success ? parsed.data.origins : [];
    } catch {
      return [];
    }
  };

  return {
    async put(html) {
      await ensure();
      const sha256 = createHash('sha256').update(html).digest('hex');
      await writePrivate(directory, `${sha256}.html`, html);
      return { sha256, bytes: html.byteLength };
    },
    async has(sha256) {
      if (!HASH.test(sha256)) return false;
      try {
        return (await stat(join(directory, `${sha256}.html`))).isFile();
      } catch {
        return false;
      }
    },
    origins: readOrigins,
    addOrigin: (sha256, origin) =>
      serial(async () => {
        if (!HASH.test(sha256)) return;
        await ensure();
        const known = await readOrigins(sha256);
        if (
          known.some(
            item =>
              item.server === origin.server && item.tool === origin.tool && item.resourceUri === origin.resourceUri,
          )
        )
          return;
        const next = [...known, origin].slice(-MAX_ORIGINS);
        await writePrivate(directory, `${sha256}.json`, new TextEncoder().encode(JSON.stringify({ origins: next })));
      }),
  };
}
