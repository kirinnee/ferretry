/**
 * Transcript files for the Tail host's taps, on the real file system. Reads are positioned and bounded; nothing here keeps a
 * file open between two reads, so a harness that rotates, truncates or replaces its transcript is simply read again.
 *
 * The path is not trusted. `guard` is the host's fence (the kernel's fence code, as a library, over the harness homes this
 * host may read); a file it refuses is `unreadable`, and so is anything that is not a plain file reached without following a
 * link (`O_NOFOLLOW`), so a link swapped in after the check reaches nothing.
 */
import { type FSWatcher, constants, watch } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { type Result, err, ok } from '@ferretry/std';
import type { TranscriptFiles, TranscriptRead } from '../lib/taps.ts';

export interface TranscriptFilesDeps {
  /** Whether this host may read the file (inside a harness home it fences). Absent a yes, nothing is read. */
  readonly guard: (file: string) => boolean | Promise<boolean>;
  /** The file system, replaceable by a test: `fs.open` and `fs.watch`. */
  readonly open?: (file: string, flags: number) => Promise<FileHandle>;
  readonly watch?: (file: string, listener: () => void) => Pick<FSWatcher, 'on' | 'close'>;
}

const NO_BYTES = new Uint8Array();

export function nodeTranscriptFiles(deps: TranscriptFilesDeps): TranscriptFiles {
  const openFile = deps.open ?? open;
  const watchFile = deps.watch ?? ((file, listener) => watch(file, listener));
  return {
    read: async (file, from, max): Promise<Result<TranscriptRead, 'missing' | 'unreadable'>> => {
      if (!isAbsolute(file) || !(await deps.guard(file))) return err('unreadable');
      let handle: FileHandle;
      try {
        handle = await openFile(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      } catch (failure) {
        return err((failure as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable');
      }
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) return err('unreadable');
        if (from >= stat.size) return ok({ bytes: NO_BYTES, size: stat.size });
        const buffer = Buffer.alloc(Math.min(max, stat.size - from));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
        return ok({ bytes: buffer.subarray(0, bytesRead), size: stat.size });
      } catch {
        return err('unreadable');
      } finally {
        await handle.close().catch(() => undefined);
      }
    },
    watch: (file, wake) => {
      try {
        const watcher = watchFile(file, () => wake());
        // A watcher that fails later (the file went away) says nothing: the host's 1 s sweep is the net under it.
        watcher.on('error', () => undefined);
        return () => watcher.close();
      } catch {
        return () => undefined;
      }
    },
  };
}
