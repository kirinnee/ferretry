import { closeSync, constants, fstatSync, lstatSync, readdirSync, readlinkSync, readSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { FencedPath } from '../contract/bound.ts';
import type { ScratchDirectory, ScratchEntry, ScratchPort } from '../contract/ports.ts';
import { loadDescriptorCalls, O_CLOEXEC, type DescriptorCalls } from './adapters/pinned/descriptor-calls.ts';
import { readBounded } from './lib/bounded-read.ts';

const MAX_READ_BYTES = 1_048_576;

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
 * The folder is HELD open from the moment it is made. Every READ (`readFile`, `identify`) walks from that descriptor one
 * name at a time with `openat` and `O_NOFOLLOW`, so a middle folder another process of this user swaps for a link is
 * refused, never followed, and a name that became a named pipe is refused without waiting for a writer.
 */
export function scratchPort(prefix = 'ferretry-'): ScratchPort {
  let loaded: DescriptorCalls | undefined;
  const calls = (): DescriptorCalls => (loaded ??= loadDescriptorCalls());
  return {
    open: async (): Promise<ScratchDirectory> => {
      const path = await realpath(await mkdtemp(`${tmpdir()}/${prefix}`));
      await chmod(path, 0o700);
      const held = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const links = new Set<string>();
      let closed = false;
      const inside = (rel: string): string => {
        if (closed) throw new Error('the scratch folder is closed');
        const name = checked(rel);
        const parts = name.split('/');
        for (let i = 1; i <= parts.length; i += 1)
          if (links.has(parts.slice(0, i).join('/'))) throw new TypeError('a scratch name may not pass through a link');
        return `${path}/${name}`;
      };
      /**
       * Opens every folder above the last name of `rel`, each from the one before and never through a link, and hands
       * the last folder's descriptor and the last name to `use`; every descriptor it opened is closed after.
       */
      const walk = <T>(rel: string, use: (folder: number, name: string) => T): T => {
        if (closed) throw new Error('the scratch folder is closed');
        const parts = checked(rel).split('/');
        const name = parts.pop() as string;
        const opened: number[] = [];
        try {
          let folder = held.fd;
          for (const part of parts) {
            folder = calls().openat(folder, part, STEP | constants.O_DIRECTORY, 0);
            opened.push(folder);
          }
          return use(folder, name);
        } finally {
          for (const fd of opened) closeSync(fd);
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
        readFile: async rel =>
          walk(rel, (folder, name) => {
            const fd = calls().openat(folder, name, STEP, 0);
            try {
              if (!fstatSync(fd).isFile()) throw new Error('a scratch file read is a regular file of at most 1 MiB');
              return readBounded(target => readSync(fd, target, 0, target.length, null), MAX_READ_BYTES);
            } finally {
              closeSync(fd);
            }
          }),
        identify: async rel => {
          if (closed) throw new Error('the scratch folder is closed');
          if (rel === '') return entryOf(fstatSync(held.fd, { bigint: true }));
          // The last name is looked at, never opened and never followed: a link is reported as a link, with its text.
          return walk(rel, (folder, name) => {
            const at = `/proc/self/fd/${folder}/${name}`;
            const info = lstatSync(at, { bigint: true });
            return entryOf(info, info.isSymbolicLink() ? readlinkSync(at) : undefined);
          });
        },
        list: async rel => {
          if (closed) throw new Error('the scratch folder is closed');
          const names = (fd: number): readonly string[] => readdirSync(`/proc/self/fd/${fd}`);
          if (rel === '') return names(held.fd);
          // The last name is opened as a folder and never through a link (`O_NOFOLLOW`): a link answers an error.
          return walk(rel, (folder, name) => {
            const fd = calls().openat(folder, name, STEP | constants.O_DIRECTORY, 0);
            try {
              return names(fd);
            } finally {
              closeSync(fd);
            }
          });
        },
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
