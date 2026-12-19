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
    const bytes = new Uint8Array(file.bytes);
    let filled = 0;
    while (filled < file.bytes) {
      const { bytesRead } = await handle.read(bytes, filled, file.bytes - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    // One more byte means the file grew after the size check: it is no longer the pinned one.
    const extra = await handle.read(new Uint8Array(1), 0, 1, file.bytes);
    if (
      filled !== file.bytes ||
      extra.bytesRead !== 0 ||
      createHash('sha256').update(bytes).digest('hex') !== file.sha256
    )
      throw new Error('a speech file is not the pinned one');
    return bytes;
  } finally {
    await handle.close();
  }
}

/**
 * Reads a file the BINARY itself carries (an import `with { type: 'file' }`) and checks it against the pin. Not `readPinned`: in a
 * compiled binary the path is inside Bun's embedded filesystem (`/$bunfs/…`), which `node:fs` cannot open (ENOENT, measured on bun
 * 1.4.4, with every flag) and only `Bun.file` reads. Nothing outside the binary can swap what it holds, so there is no link or
 * regular-file question to ask; the size and the SHA-256 are still checked, so a wrong build fails here, not in the codec.
 */
export async function readEmbeddedPinned(file: PinnedFile): Promise<Uint8Array> {
  const embedded = Bun.file(file.path);
  // The size is known before a byte is read, so what is read is never larger than the pin.
  if (embedded.size !== file.bytes) throw new Error('an embedded file is not the pinned one');
  const bytes = new Uint8Array(await embedded.arrayBuffer());
  if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
    throw new Error('an embedded file is not the pinned one');
  return bytes;
}
