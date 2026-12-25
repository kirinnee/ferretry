/**
 * The real `/proc`, as a {@link ProcSource}: each process is read through ONE open directory handle, so every file of it
 * (`stat`, `cgroup`, `status`, `exe`) belongs to the same incarnation even if the number is used again meanwhile: an exited
 * process's directory fails to read, it never resolves to the new owner of the number. Linux only: elsewhere the list is empty,
 * so nothing is ever listed as outside a ferret (the contract's `no-groups`).
 *
 * ERRORS: only "no such file" and "no such process" mean the process is gone. The program file link may also be refused (the
 * kernel will not tell another user's, or an SSH login's): that is `undefined`, which the never-list treats as unreadable. Anything
 * else (no free file handles, a busy computer) THROWS, and so does a list that cannot be read: a failed read is never taken for a
 * process that is gone.
 *
 * Reads only the four names above. Never `cmdline`, `environ`, `fd` or `cwd`: a ferret's own hold its whole brief.
 */
import { join } from 'node:path';
import type { ProcHandle, ProcSource } from '../../lib/end-outside/proc-facts.ts';
import { hostPlatform, open, readdir, readFile, readlink } from '../host/fs.ts';

const GONE = new Set(['ENOENT', 'ESRCH']);
const EXE_UNTOLD = new Set(['ENOENT', 'ESRCH', 'EACCES', 'EPERM']);

function code(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

export function fsProcSource(root = '/proc'): ProcSource {
  return {
    list: async () => {
      if (hostPlatform !== 'linux') return [];
      const names = await readdir(root);
      return names.filter(name => /^[1-9][0-9]{0,9}$/u.test(name)).map(Number);
    },
    open: async pid => {
      if (hostPlatform !== 'linux') return undefined;
      let directory: Awaited<ReturnType<typeof open>>;
      try {
        directory = await open(join(root, String(pid)), 'r');
      } catch (error) {
        if (GONE.has(code(error) ?? '')) return undefined;
        throw error;
      }
      const pinned = `/proc/self/fd/${directory.fd}`;
      const handle: ProcHandle = {
        file: async name => {
          try {
            return await readFile(join(pinned, name), 'utf8');
          } catch (error) {
            if (GONE.has(code(error) ?? '')) return undefined;
            throw error;
          }
        },
        exe: async () => {
          try {
            return await readlink(join(pinned, 'exe'));
          } catch (error) {
            if (EXE_UNTOLD.has(code(error) ?? '')) return undefined;
            throw error;
          }
        },
        close: async () => await directory.close(),
      };
      return handle;
    },
  };
}
