import { createHash } from 'node:crypto';
import type { PinnedFile } from '../lib/engine/protocol.ts';

/**
 * Reads a file a load was told about and checks the bytes it just read against the pin (size and SHA-256), on the worker's own
 * thread. What is loaded is exactly what was checked: there is no gap between the two for a file to be swapped in.
 */
export async function readPinned(file: PinnedFile): Promise<Uint8Array> {
  const bytes = new Uint8Array(await Bun.file(file.path).arrayBuffer());
  if (bytes.byteLength !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
    throw new Error('a speech file is not the pinned one');
  return bytes;
}
