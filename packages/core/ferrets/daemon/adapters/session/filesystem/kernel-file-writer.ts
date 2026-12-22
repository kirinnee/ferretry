import { FsError, type RootHandle } from '@ferretry/kernel/contract';
import type { SessionFileWriter } from '../../../lib/session/filesystem/ports.ts';
import { SaveRefusal } from '../../../lib/session/filesystem/save.ts';
import { refusalOf } from './kernel-root-pinner.ts';

/**
 * The save's one write, over a ferret's `work` root: `writeBytes(path, bytes, { replaceExisting: true })`, which the kernel
 * does atomically (a new temp file in the same folder, renamed over the name), never through a link, keeping the file's mode,
 * and refusing the state home by name. The kernel owns the replacing; nothing here makes a temp file or renames.
 *
 * Its refusals are said in the viewer's vocabulary ({@link FsError}); one this adapter does not know is raised as it is,
 * never as a softer one.
 */

/** What of a root the writer needs: the lexical check and the replace. */
export type WritableRoot = Pick<RootHandle, 'resolve' | 'writeBytes'>;

export class KernelSessionFileWriter implements SessionFileWriter {
  constructor(private readonly root: WritableRoot) {}

  async replace(rel: string, bytes: Uint8Array, lastLook?: () => Promise<void>): Promise<void> {
    const checked = this.root.resolve(rel);
    if (!checked.ok) throw new FsError('escapes_root', `${rel} is not inside the session folder`);
    try {
      await this.root.writeBytes(checked.value, bytes, {
        replaceExisting: true,
        ...(lastLook === undefined ? {} : { beforeReplace: lastLook }),
      });
    } catch (error) {
      throw writeRefusal(error, rel);
    }
  }
}

/** The viewer's refusal for the root's refusal of a write. */
function writeRefusal(error: unknown, rel: string): unknown {
  switch (refusalOf(error)) {
    // Nothing is at the name any more (the kernel says `outside` for a leaf it cannot find): a save never creates it.
    case 'outside':
      return new FsError('not_found', `${rel} is gone, and a save never makes a file`);
    case 'link_escape':
    case 'not_a_file':
    case 'device_file':
      return new FsError('not_a_file', `${rel} is not a regular file any more, so it is not saved`);
    // The folder or the temp name moved under the write: nothing was replaced, and the file may have changed.
    case 'changed':
      return new SaveRefusal('changed', `${rel} changed while it was being saved, so nothing was written`);
    case 'fenced':
    case 'hard_link':
      return new FsError(
        'denied',
        `${rel} is inside this daemon's state home or has more than one name, so it is not saved`,
      );
    default:
      return error;
  }
}
