/**
 * What the kernel reads about ONE live process so a helper connection can be judged (`../lib/helper-attest.ts`): its
 * parent, when it started, which file it runs, its argument list and its environment, exactly as it was started.
 * Nothing here is returned upward except those facts, and only the channel's own judgement reads the values: no log line
 * and no error carries one.
 *
 * Linux only: `/proc/<pid>/{stat,exe,cmdline,environ}` (the executable by `stat` of `/proc/<pid>/exe`, which follows the
 * link to the file itself, so a deleted or replaced path cannot lie). macOS has no `/proc` and no reader here: the helper
 * channel refuses to open there (`linux_only`), so no unproved code reads a process on a Mac. Any fact that cannot be
 * read makes the whole answer `undefined`: unknowable is refused by the caller. Every read stops after 1 MiB.
 */
import { open, stat } from 'node:fs/promises';
import type { FactDepth, ProcessFacts } from '../lib/helper-attest.ts';

export interface ProcessFactsOptions {
  /** Where Linux keeps its process table. A parameter so a test can point it at a fixture tree. */
  readonly procRoot?: string;
}

export interface ProcessFactsReader {
  /**
   * The facts of `pid` now, down to `depth` (default: all of them), or `undefined` when any of them cannot be read (gone, not ours,
   * unreadable, oversize). `stat` reads its parent and start time only; `executable` adds the file it runs; `full` adds the
   * arguments and the environment, which are the process's own memory and the only costly read.
   */
  read(pid: number, depth?: FactDepth): Promise<ProcessFacts | undefined>;
}

const MAX_BYTES = 1_048_576;

/** A `/proc` file read in chunks (its reported size is 0), refused past 1 MiB. */
async function readProc(path: string): Promise<string | undefined> {
  const handle = await open(path, 'r').catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (bytesRead === 0) return buffer.toString('utf8', 0, length);
      length += bytesRead;
      if (length > MAX_BYTES) return undefined;
    }
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** NUL-separated entries (the last one ends with its own NUL). */
const entries = (text: string): readonly string[] => (text === '' ? [] : text.replace(/\0$/u, '').split('\0'));

export function hostProcessFacts(options: ProcessFactsOptions = {}): ProcessFactsReader {
  const proc = options.procRoot ?? '/proc';
  return Object.freeze({
    read: async (pid: number, depth: FactDepth = 'full'): Promise<ProcessFacts | undefined> => {
      if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
      const text = await readProc(`${proc}/${pid}/stat`);
      // After the command's closing `)`: state, ppid, … and the start time (field 22 overall, the 20th from here).
      const fields = text
        ?.slice(text.lastIndexOf(')') + 1)
        .trim()
        .split(/\s+/u);
      const parent = Number(fields?.[1]);
      const startedAt = Number(fields?.[19]);
      if (!Number.isSafeInteger(parent) || !Number.isSafeInteger(startedAt)) return undefined;
      if (depth === 'stat')
        return { pid, parent, startedAt, depth, executable: undefined, arguments: [], environment: [] };
      const executable = await stat(`${proc}/${pid}/exe`, { bigint: true }).then(
        info => ({ dev: info.dev, ino: info.ino }),
        () => undefined,
      );
      if (depth === 'executable') return { pid, parent, startedAt, depth, executable, arguments: [], environment: [] };
      const [environment, command] = await Promise.all([
        readProc(`${proc}/${pid}/environ`),
        readProc(`${proc}/${pid}/cmdline`),
      ]);
      if (environment === undefined || command === undefined) return undefined;
      return {
        pid,
        parent,
        startedAt,
        depth,
        executable,
        arguments: entries(command),
        environment: entries(environment),
      };
    },
  });
}
