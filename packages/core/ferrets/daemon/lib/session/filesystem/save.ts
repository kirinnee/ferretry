import { createHash } from 'node:crypto';
import { SAVE_MAX_BYTES, type SaveRefusalCode } from '../../../../contract/file-save.ts';
import { looksBinary } from './path-policy.ts';

/**
 * The pieces of a person's SAVE that are not a gate: what is refused with a word of its own, the hash a version is, the
 * check of the text that was sent, and the lock that makes "look, compare, write" one step per real file. The gates
 * themselves (containment, denylist, gitignore, the state-home fence, links) are the service's, run for the file as it is NOW.
 */

/** A save refused with a code of its own. The route says it as a status; `current` is the file as it is now, when it may be shown. */
export class SaveRefusal extends Error {
  constructor(
    readonly code: SaveRefusalCode,
    message: string,
    readonly current?: { readonly content: string; readonly version: string },
  ) {
    super(message);
    this.name = 'SaveRefusal';
  }
}

/** The version of some bytes: the SHA-256, as 64 lowercase hex characters. */
export const versionOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The exact bytes a save writes, or the refusal before any work: text that is not well formed (a lone surrogate would be
 * written as U+FFFD, not as it was sent), more than {@link SAVE_MAX_BYTES} (the editor could not open it again), or a NUL
 * in the sniff window (the file would turn binary and stop being editable). A BOM, line endings and the final newline are
 * the string's own, written as they are.
 */
export function bytesToSave(content: string): Uint8Array {
  if (!content.isWellFormed())
    throw new SaveRefusal('invalid_content', 'the text holds a character that cannot be written as UTF-8');
  const bytes = new TextEncoder().encode(content);
  if (bytes.byteLength > SAVE_MAX_BYTES)
    throw new SaveRefusal('too_large', `the text is over the ${SAVE_MAX_BYTES}-byte limit a file is edited at`);
  if (looksBinary(bytes))
    throw new SaveRefusal('invalid_content', 'the text holds a NUL byte, so the file would stop being text');
  return bytes;
}

/**
 * One save at a time per real file. Keyed by the pinned root's real path and the file's name beneath it, because the
 * walk allows no link and a file with two names is refused, so that pair names the file. A lock is held by the mount, one
 * for the daemon: the service itself keeps no state.
 */
export class SaveLocks {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    const mine = before.then(work, work);
    const tail = mine.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await mine;
    } finally {
      // The last one out clears the name, so the map holds only files being saved right now.
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
