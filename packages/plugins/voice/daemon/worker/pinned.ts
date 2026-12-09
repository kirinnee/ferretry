import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { PinnedFile } from '../lib/engine/protocol.ts';
import { NO_FOLLOW_READ } from './bulk-ops.ts';

/**
 * Reads a file a load was told about and checks the bytes it just read against the pin (size and SHA-256), on the worker's own
 * thread. What is loaded is exactly what was checked: there is no gap between the two for a file to be swapped in. The name is
 * opened WITHOUT following a link and must be a regular file of the pinned size (read from that one handle, never the name twice).
 */
export async function readPinned(file: PinnedFile): Promise<Uint8Array> {
  const handle = await open(file.path, NO_FOLLOW_READ);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== file.bytes) throw new Error('a speech file is not the pinned one');
    const bytes = new Uint8Array(await handle.readFile());
    if (bytes.byteLength !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw new Error('a speech file is not the pinned one');
    return bytes;
  } finally {
    await handle.close();
  }
}
