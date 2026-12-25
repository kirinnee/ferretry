/**
 * The real disk under the copy before an update (`../backup/before-start.ts`): `node:fs` and SQLite only here, as the
 * kernel's other host adapters do. Nothing follows a link: a source is opened `O_NOFOLLOW` and must be a regular
 * file, a folder is read with `lstat`, a removal does not enter a link.
 */
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  statfs,
} from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { CopyDisk, DiskEntry } from '../backup/disk.ts';
import { embeddedWorkerUrl } from './embedded-worker.ts';

const BLOCK = 1024 * 1024;
const SYNC_TOLERATED = new Set(['EINVAL', 'ENOTSUP', 'EPERM']);
const UNREADABLE = new Set(['EACCES', 'EPERM']);

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function walkInto(root: string, relative: string, out: DiskEntry[]): Promise<void> {
  const folder = relative === '' ? root : `${root}/${relative}`;
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    // A folder this user may not read cannot be copied, and the new build cannot read it either: it is named, not fatal.
    if (!UNREADABLE.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
    out.push({ path: relative, kind: 'unreadable', size: 0 });
    return;
  }
  for (const name of names) {
    const path = relative === '' ? name : `${relative}/${name}`;
    const info = await lstat(`${root}/${path}`);
    if (info.isDirectory()) {
      out.push({ path, kind: 'directory', size: 0 });
      await walkInto(root, path, out);
    } else if (info.isFile()) out.push({ path, kind: 'file', size: info.size });
    else if (info.isSymbolicLink()) out.push({ path, kind: 'link', size: 0 });
    else out.push({ path, kind: 'other', size: 0 });
  }
}

async function writeThrough(
  path: string,
  mode: number,
  fill: (write: (chunk: Uint8Array) => Promise<void>) => Promise<void>,
): Promise<void> {
  const target = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    mode,
  );
  try {
    // The umask must not decide the mode of a copy of private data.
    await target.chmod(mode);
    await fill(async chunk => {
      let done = 0;
      while (done < chunk.length) done += (await target.write(chunk, done, chunk.length - done)).bytesWritten;
    });
    await target.sync();
  } finally {
    await target.close();
  }
}

/** What `/proc` says another process holds open, among `wanted` (real paths). `undefined` where there is no `/proc`. */
async function heldByOthers(
  wanted: ReadonlySet<string>,
): Promise<readonly { path: string; pid: number; program: string }[] | undefined> {
  let pids: string[];
  try {
    pids = (await readdir('/proc')).filter(name => /^\d+$/u.test(name) && Number(name) !== process.pid);
  } catch {
    return undefined;
  }
  const held: { path: string; pid: number; program: string }[] = [];
  for (const pid of pids) {
    let fds: string[];
    try {
      fds = await readdir(`/proc/${pid}/fd`);
    } catch {
      continue; // another user's process, or one that just ended: it holds nothing of ours
    }
    for (const fd of fds) {
      const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => undefined);
      if (
        target === undefined ||
        !wanted.has(target) ||
        held.some(one => one.pid === Number(pid) && one.path === target)
      )
        continue;
      const program = (await readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '')).trim();
      held.push({ path: target, pid: Number(pid), program: program === '' ? 'a program' : program });
    }
  }
  return held;
}

export function nodeCopyDisk(): CopyDisk {
  return {
    async walk(root) {
      const out: DiskEntry[] = [];
      try {
        await walkInto(root, '', out);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      return out;
    },
    async list(path) {
      return await readdir(path).catch(error => {
        if (isMissing(error)) return [];
        throw error;
      });
    },
    async fileSize(path) {
      const info = await lstat(path).catch(() => undefined);
      return info?.isFile() === true ? info.size : undefined;
    },
    async exists(path) {
      return (await lstat(path).catch(() => undefined)) !== undefined;
    },
    async kind(path) {
      const info = await lstat(path).catch(() => undefined);
      if (info === undefined) return 'missing';
      if (info.isSymbolicLink()) return 'link';
      if (info.isDirectory()) return 'directory';
      return info.isFile() ? 'file' : 'other';
    },
    async readText(path, maxBytes) {
      const info = await lstat(path).catch(() => undefined);
      if (info === undefined || !info.isFile() || info.size > maxBytes) return undefined;
      return await readFile(path, 'utf8');
    },
    async readHead(path, bytes) {
      let handle: FileHandle | undefined;
      try {
        handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        if (!(await handle.stat()).isFile()) return undefined;
        const buffer = new Uint8Array(bytes);
        const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
        return new TextDecoder().decode(buffer.subarray(0, bytesRead));
      } catch {
        return undefined;
      } finally {
        await handle?.close();
      }
    },
    async mkdirp(path, mode) {
      await mkdir(path, { recursive: true, mode });
      // The umask must not decide the mode of a folder that holds a copy of private data.
      await chmod(path, mode);
    },
    async copyFile(from, to, mode) {
      const source = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!(await source.stat()).isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ENOTSUP' });
        await writeThrough(to, mode, async write => {
          const buffer = new Uint8Array(BLOCK);
          for (;;) {
            const { bytesRead } = await source.read(buffer, 0, BLOCK, null);
            if (bytesRead === 0) return;
            await write(buffer.subarray(0, bytesRead));
          }
        });
      } finally {
        await source.close();
      }
    },
    async writeNew(path, text, mode) {
      await writeThrough(path, mode, async write => await write(new TextEncoder().encode(text)));
    },
    async writeAtomic(path, text, mode) {
      const temporary = `${path}.${process.pid}.tmp`;
      await rm(temporary, { force: true });
      await writeThrough(temporary, mode, async write => await write(new TextEncoder().encode(text)));
      await rename(temporary, path);
      await this.syncFolder(path.slice(0, path.lastIndexOf('/')));
    },
    async syncFolder(path) {
      const folder = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
      try {
        await folder.sync();
      } catch (error) {
        if (!SYNC_TOLERATED.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      } finally {
        await folder.close();
      }
    },
    async rename(from, to) {
      await rename(from, to);
    },
    async removeTree(path) {
      await rm(path, { recursive: true, force: true });
    },
    async freeBytes(path) {
      try {
        const space = await statfs(path);
        return Number(space.bavail) * Number(space.bsize);
      } catch {
        return undefined;
      }
    },
    async heldOpen(paths) {
      const real = new Map<string, string>();
      for (const path of paths) {
        const resolved = await realpath(path).catch(() => undefined);
        if (resolved !== undefined) real.set(resolved, path);
      }
      const held = await heldByOthers(new Set(real.keys()));
      return held?.map(one => ({ ...one, path: real.get(one.path) as string }));
    },
    async checkDatabase(path) {
      try {
        const db = new Database(path, { readonly: true });
        try {
          const rows = db.query<{ quick_check: string }, []>('PRAGMA quick_check').all();
          return rows.length === 1 && rows[0]?.quick_check === 'ok' ? 'ok' : (rows[0]?.quick_check ?? 'no answer');
        } finally {
          db.close();
        }
      } catch (error) {
        return error instanceof Error ? error.message : 'it would not open';
      }
    },
    async programDigest(url) {
      try {
        const real = embeddedWorkerUrl(url);
        if (real.protocol !== 'file:') return undefined;
        return createHash('sha256')
          .update(await readFile(fileURLToPath(real)))
          .digest('hex');
      } catch {
        return undefined;
      }
    },
  };
}
