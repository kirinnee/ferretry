import { constants } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  type FileHandle,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { FencedPath } from '../contract/bound.ts';
import type { ScratchDirectory, ScratchEntry, ScratchPort } from '../contract/ports.ts';
import { O_CLOEXEC } from './adapters/pinned/descriptor-calls.ts';

/** A plain relative name inside the scratch folder: no `..`, `.`, empty part, leading `/` or NUL. */
function checked(rel: string): string {
  if (
    rel === '' ||
    rel.startsWith('/') ||
    rel.includes('\0') ||
    rel.split('/').some(p => p === '' || p === '.' || p === '..')
  )
    throw new TypeError('a scratch name is a plain relative path');
  return rel;
}

/** Flags every step of a walk opens with: no link followed, never a wait for a writer, never inherited by a child. */
const STEP = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_CLOEXEC;

/**
 * Fresh private folders (today's `mkdtemp(tmpdir(), 'ferretry-diff-')`, 0700), each removed recursively on close.
 * A link this folder made is never written THROUGH: a name at or under one is refused, and a file is created with
 * `O_CREAT|O_EXCL|O_NOFOLLOW`, so staging a symlink side cannot turn a later write into one outside the folder.
 *
 * The folder is HELD open from the moment it is made. Every READ (`identify`, `list`) walks from that descriptor one
 * name at a time (a path through the daemon's own `/proc/<pid>/fd/<n>`, whose last component is always new, so
 * `O_NOFOLLOW` guards it), so a middle folder another process of this user swaps for a link is refused, never followed,
 * and a name that became a named pipe is refused without waiting for a writer. The folder can be on a disk, so every step is
 * asynchronous: the daemon's main thread never waits on it.
 *
 * A read can now be interrupted, so `close()` marks the folder closed (a new read is refused), WAITS for every read still
 * running, and only then closes the held handle and removes the folder: a closed number may already belong to another file.
 * Every file handle a read opened is closed by its own `close()`, in a `finally`, never by closing its number by hand.
 */
export function scratchPort(prefix = 'ferretry-'): ScratchPort {
  return {
    open: async (): Promise<ScratchDirectory> => {
      const path = await realpath(await mkdtemp(`${tmpdir()}/${prefix}`));
      await chmod(path, 0o700);
      const held = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const links = new Set<string>();
      const reading = new Set<Promise<unknown>>();
      let closed = false;
      const inside = (rel: string): string => {
        if (closed) throw new Error('the scratch folder is closed');
        const name = checked(rel);
        const parts = name.split('/');
        for (let i = 1; i <= parts.length; i += 1)
          if (links.has(parts.slice(0, i).join('/'))) throw new TypeError('a scratch name may not pass through a link');
        return `${path}/${name}`;
      };
      const through = (handle: FileHandle): string => `/proc/${process.pid}/fd/${handle.fd}`;
      /**
       * A read, counted while it runs: `close()` waits for it. It refuses at once when the folder is closed, and it is
       * entered with the held handle open (close() has not passed its wait), so no number it names can be another file's.
       */
      const read = async <T>(work: () => Promise<T>): Promise<T> => {
        if (closed) throw new Error('the scratch folder is closed');
        const running = work();
        reading.add(running);
        try {
          return await running;
        } finally {
          reading.delete(running);
        }
      };
      /**
       * Opens every folder above the last name of `rel`, each from the one before and never through a link, and hands
       * the path of the last folder and the last name to `use`; every handle it opened is closed, by itself, after.
       */
      const walk = async <T>(rel: string, use: (folder: string, name: string) => Promise<T>): Promise<T> => {
        const parts = checked(rel).split('/');
        const name = parts.pop() as string;
        const opened: FileHandle[] = [];
        try {
          let folder = through(held);
          for (const part of parts) {
            const handle = await open(`${folder}/${part}`, STEP | constants.O_DIRECTORY);
            opened.push(handle);
            folder = through(handle);
          }
          return await use(folder, name);
        } finally {
          for (const handle of opened) await handle.close();
        }
      };
      return {
        path: path as FencedPath,
        makeDirectory: async (rel, mode = 0o700) => {
          await mkdir(inside(rel), { recursive: true, mode });
        },
        writeFile: async (rel, data, mode = 0o600) => {
          const target = inside(rel);
          const handle = await open(
            target,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
            mode,
          );
          try {
            await handle.writeFile(data);
            // a created file's mode is subject to umask; chmod on the open handle is not
            await handle.chmod(mode);
          } finally {
            await handle.close();
          }
        },
        identify: rel =>
          read(async () => {
            if (rel === '') return entryOf(await held.stat({ bigint: true }));
            // The last name is looked at, never opened and never followed: a link is reported as a link, with its text.
            return await walk(rel, async (folder, name) => {
              const at = `${folder}/${name}`;
              const info = await lstat(at, { bigint: true });
              const target = info.isSymbolicLink() ? await readlink(at) : undefined;
              // Two steps (look, then read the text): one answer never mixes two states of the entry.
              const again = await lstat(at, { bigint: true });
              if (again.dev !== info.dev || again.ino !== info.ino || again.ctimeNs !== info.ctimeNs)
                throw new Error('a scratch entry changed while it was looked at');
              return entryOf(info, target);
            });
          }),
        list: rel =>
          read(async () => {
            if (rel === '') return await readdir(through(held));
            // The last name is opened as a folder and never through a link (`O_NOFOLLOW`): a link answers an error.
            return await walk(rel, async (folder, name) => {
              const handle = await open(`${folder}/${name}`, STEP | constants.O_DIRECTORY);
              try {
                return await readdir(through(handle));
              } finally {
                await handle.close();
              }
            });
          }),
        anchored: rel => {
          if (closed) throw new Error('the scratch folder is closed');
          if (process.platform !== 'linux')
            throw new Error('a scratch folder is reached through the daemon descriptor on Linux only');
          const base = `/proc/${process.pid}/fd/${held.fd}`;
          return (rel === undefined ? base : `${base}/${checked(rel)}`) as FencedPath;
        },
        symlink: async (rel, target) => {
          const at = inside(rel);
          await symlink(target, at);
          links.add(checked(rel));
        },
        close: async () => {
          if (closed) return;
          closed = true;
          // Every read still running ends first (it may be looking through the held number); only then does that number go.
          await Promise.allSettled([...reading]);
          await held.close();
          await rm(path, { recursive: true, force: true });
        },
      };
    },
  };
}

function entryOf(
  info: {
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
    dev: bigint;
    ino: bigint;
    ctimeNs: bigint;
  },
  target?: string,
): ScratchEntry {
  const kind = info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other';
  return { kind, dev: info.dev, ino: info.ino, ctimeNs: info.ctimeNs, ...(target === undefined ? {} : { target }) };
}
