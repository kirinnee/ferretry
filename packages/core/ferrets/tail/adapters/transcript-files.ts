/**
 * Transcript files for the Tail host's taps, on the real file system. Reads are positioned and bounded; nothing here keeps a
 * file open between two reads, so a harness that rotates, truncates or replaces its transcript is simply read again.
 *
 * The path is not trusted, and a verdict about a NAME is not a verdict about the file that is opened. Every read is therefore
 * made through the kernel's own fence code, used as a library (build plan §8 Q3): the harness home that contains the file is
 * HELD OPEN, and the file is reached component by component from that descriptor, each one opened without following a link, so a
 * link swapped in at ANY level (a parent folder as much as the file itself) is refused rather than followed, and the identity and
 * size reported are those of the descriptor the bytes came from. A path outside every home this host may read is refused.
 */
import { type FSWatcher, watch } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, sep } from 'node:path';
import { type PinnedTarget, type SessionRootPinner, FsError } from '@ferretry/kernel/contract';
import { platformRootPinner } from '@ferretry/kernel/host';
import { type Result, err, ok } from '@ferretry/std';
import { transcriptSourceIdentity } from '../../contract/transcript-bytes.ts';
import type { TranscriptFiles, TranscriptRead } from '../lib/taps.ts';

export interface TranscriptFilesDeps {
  /** The harness homes this host may read (absolute folders). A file that is not beneath one of them is never opened. */
  readonly roots: readonly string[];
  /** The kernel's descriptor walk. The default is the platform's own ({@link platformRootPinner}). */
  readonly pinner?: Pick<SessionRootPinner, 'pin'>;
  /** The file watch, replaceable by a test: `fs.watch`. */
  readonly watch?: (file: string, listener: () => void) => Pick<FSWatcher, 'on' | 'close'>;
}

const NO_BYTES = new Uint8Array();
/** A transcript may be as large as the disk allows: the size of the FILE is not a limit here, one bounded read is. */
const ANY_SIZE = Number.MAX_SAFE_INTEGER;

/** The home that holds `file`, and the path beneath it; the longest home wins when homes nest. */
function homeOf(roots: readonly string[], file: string): { root: string; rel: string } | undefined {
  let best: { root: string; rel: string } | undefined;
  for (const root of roots) {
    const base = root.endsWith(sep) ? root : `${root}${sep}`;
    if (!file.startsWith(base) || file.length === base.length) continue;
    // A prefix is not a containment: `<home>/../elsewhere` starts with the home. Every part beneath it must be a plain name.
    if (
      file
        .slice(base.length)
        .split(sep)
        .some(part => part === '' || part === '.' || part === '..')
    )
      continue;
    if (best === undefined || root.length > best.root.length) best = { root, rel: file.slice(base.length) };
  }
  return best;
}

const identityOf = (target: PinnedTarget): string => {
  const leaf = target.identities.at(-1);
  return `${leaf?.dev ?? 0n}:${leaf?.ino ?? 0n}`;
};

export function nodeTranscriptFiles(deps: TranscriptFilesDeps): TranscriptFiles {
  const pinner = deps.pinner ?? platformRootPinner();
  const watchFile = deps.watch ?? ((file, listener) => watch(file, listener));
  return {
    read: async (file, from, max): Promise<Result<TranscriptRead, 'missing' | 'unreadable'>> => {
      const home = isAbsolute(file) ? homeOf(deps.roots, file) : undefined;
      if (home === undefined) return err('unreadable');
      let held: Awaited<ReturnType<typeof pinner.pin>> | undefined;
      let target: PinnedTarget | undefined;
      try {
        held = await pinner.pin(home.root, { fence: 'none' });
        target = await held.open(home.rel);
        if (target.metadata.type !== 'file') return err('unreadable');
        const { size } = target.metadata;
        const identity = identityOf(target);
        const leaf = target.identities.at(-1);
        const birth = leaf?.birthNs;
        const sourceId =
          birth === undefined || birth === 0n
            ? undefined
            : transcriptSourceIdentity(createHash('sha256').update(`${file}\0${identity}\0${birth}`).digest('hex'));
        const origin = sourceId === undefined ? {} : { sourceId };
        if (from >= size) return ok({ bytes: NO_BYTES, size, identity, ...origin });
        const bytes = await target.read(ANY_SIZE, { start: from, length: Math.min(max, size - from) });
        return bytes === undefined ? err('unreadable') : ok({ bytes, size, identity, ...origin });
      } catch (failure) {
        return err(failure instanceof FsError && failure.code === 'not_found' ? 'missing' : 'unreadable');
      } finally {
        await target?.close().catch(() => undefined);
        await held?.close().catch(() => undefined);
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
